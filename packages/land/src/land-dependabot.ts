// `quest-land --dependabot`: request landing at most once per head for each Dependabot PR `classifyBot` accepts, and
// turn off a request GitHub kept armed across a push, on GitHub's merge queue and the watcher's own alike.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyBot, DEPENDABOT } from "@kixel-ai/quest-cli/pr/bot";
import { land } from "@kixel-ai/quest-cli/pr/hold";
import type { LandingCheck } from "@kixel-ai/quest-cli/pr/landed";
import { Refusal, type Repository } from "@kixel-ai/quest-core/forge";
import { enabledHead, headBefore } from "@kixel-ai/quest-github/activity";
import {
	array,
	GitHub,
	type GitHubDependencies,
	GitHubGraphQLError,
	type ObjectValue,
	object,
	repositoryPath,
	requirements,
	string,
} from "@kixel-ai/quest-github/client";
import { LAND_CHECK } from "@kixel-ai/quest-github/land";
import { interrupted, save } from "./land-daemon";
import { requeuedHeads } from "./land-recovery";

/** The heads already requested, by PR number, whoever requested them; both queues share it. */
export const DEPENDABOT_STATE = "dependabot.json";

/**
 * How long a refusal is reused while the PR's head, `updated_at`, and base rules stay the same. A check's rerun changes
 * none of them, so this bounds how late one that passes is noticed.
 */
export const REFUSAL_TTL = 15 * 60_000;

/** The PR's live state, and when each request to land it was made, by anyone, oldest first. */
const PICKS = `query DependabotPicks($id: ID!) { node(id: $id) { ... on PullRequest {
	state baseRefName headRefOid headRefName headRepository { nameWithOwner }
	mergeQueueEntry { id } autoMergeRequest { enabledAt commitBody }
	picks: timelineItems(last: 100, itemTypes: [ADDED_TO_MERGE_QUEUE_EVENT, AUTO_MERGE_ENABLED_EVENT, AUTO_SQUASH_ENABLED_EVENT, AUTO_REBASE_ENABLED_EVENT]) {
		nodes {
			... on AddedToMergeQueueEvent { createdAt }
			... on AutoMergeEnabledEvent { createdAt }
			... on AutoSquashEnabledEvent { createdAt }
			... on AutoRebaseEnabledEvent { createdAt }
		}
	}
} } }`;

export interface DependabotOptions {
	repository: Repository;
	base: string;
	/** The daemon's state directory. */
	state: string;
	/** Path patterns whose PRs a maintainer lands. */
	deny: readonly string[];
	/** The quest check each head must pass. */
	check: LandingCheck;
}

/** The landing step one daemon runs on each full pass of either queue. */
export class Dependabot {
	private readonly requested: Record<number, string[]>;
	/** Outcomes later passes reuse rather than read the PR again: what each rests on, and until when. */
	private readonly settled = new Map<number, { key: string; until: number }>();
	/** What was logged about each PR's head, so each reason is logged once. */
	private readonly logged = new Map<number, { head: string; reasons: Set<string> }>();
	/** PRs in `requested` found closed without merging, which a reopen puts back in the listing. */
	private readonly closed = new Set<number>();

	constructor(private readonly options: DependabotOptions) {
		const path = join(options.state, DEPENDABOT_STATE);
		this.requested = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
	}

	/** Visit the base's open, non-draft Dependabot PRs. What stops one is logged once and leaves the rest to go on. */
	async pass(deps: GitHubDependencies): Promise<string[]> {
		const { repository, base } = this.options;
		const github = new GitHub(deps);
		const lines: string[] = [];
		const path = `${repositoryPath(repository)}/pulls`;
		const open = await github.all(`${path}?state=open&base=${encodeURIComponent(base)}&per_page=100`);
		const pulls = open.filter((pull) => pull.user != null && object(pull.user).login === DEPENDABOT);
		await this.prune(github, new Set(open.map((pull) => Number(pull.number))));
		if (pulls.length === 0) return lines;
		const needs = await requirements(github, repository, base);
		// Without a queue GitHub would merge around the watcher, and the own queue refuses such a base itself.
		if (
			!needs.rules.some((rule) => rule.type === "merge_queue") &&
			!needs.checks.some(({ name }) => name === LAND_CHECK)
		)
			return lines;
		const rules = JSON.stringify(needs);
		for (const pull of pulls) {
			if (pull.draft === true) continue;
			const number = Number(pull.number);
			const head = string(object(pull.head).sha);
			const say = (reason: string) => {
				let logged = this.logged.get(number);
				if (logged?.head !== head) {
					logged = { head, reasons: new Set() };
					this.logged.set(number, logged);
				}
				// A path or a finding may hold a line break, which would pass for another log line.
				const line = reason.replace(/\s+/g, " ");
				if (!logged.reasons.has(line)) lines.push(`dependabot ${number} ${head}: ${line}`);
				logged.reasons.add(line);
			};
			try {
				await this.visit(github, deps, pull, { number, head, rules }, say);
			} catch (error) {
				if (interrupted(error)) throw error;
				say(error instanceof Error ? error.message : String(error));
			}
		}
		return lines;
	}

	private async visit(
		github: GitHub,
		deps: GitHubDependencies,
		pull: ObjectValue,
		{ number, head, rules }: { number: number; head: string; rules: string },
		say: (reason: string) => void,
	): Promise<void> {
		const { repository, state, deny, check } = this.options;
		// The watcher pushed or re-enqueued this head for a pick it is still recovering.
		if (requeuedHeads(state, number)?.heads.includes(head)) return;
		const id = string(pull.node_id);
		if (pull.auto_merge != null && !(await this.disarmed(github, number, id, head, say))) return;
		if (this.requested[number]?.includes(head)) return;

		const handoff = `${head} ${rules}`;
		const refusal = `${handoff} ${String(pull.updated_at)}`;
		const settled = this.settled.get(number);
		if (settled && (settled.key === handoff || settled.key === refusal) && deps.now() < settled.until) return;
		const pr = { ...repository, number };
		const action = await classifyBot(github, pr, { head, deny });
		if (action.action === "writer_handoff") {
			this.settled.set(number, { key: handoff, until: Number.POSITIVE_INFINITY });
			return say(`needs a maintainer: ${action.reason}`);
		}
		// Retargeted since the listing: the watcher of its new base visits it.
		if (action.base !== this.options.base) return;
		let waiting = false;
		try {
			const { outcome } = await land(
				pr,
				{
					sha: head,
					unpicked: true,
					base: action.base,
					check,
					requesting: async () => {
						waiting = !(await this.claim(github, number, id, head, say));
						if (waiting) throw new Refusal("cannot tell yet which head an earlier request was for");
					},
				},
				deps,
			);
			say(outcome);
		} catch (error) {
			if (!(error instanceof Refusal)) throw error;
			if (!waiting) this.settled.set(number, { key: refusal, until: deps.now() + REFUSAL_TTL });
			say(error.message);
		}
	}

	/**
	 * Whether the PR has no auto-merge request left, once one made for an earlier head is turned off, held or not. One
	 * for the current head is recorded and stays, as does one GitHub cannot yet tell the head of.
	 */
	private async disarmed(
		github: GitHub,
		number: number,
		id: string,
		head: string,
		say: (reason: string) => void,
	): Promise<boolean> {
		const read = async () => {
			const pull = object((await github.graphql(PICKS, { id })).node);
			const request = pull.autoMergeRequest == null ? null : string(object(pull.autoMergeRequest).enabledAt);
			return { pull, request, moved: pull.state !== "OPEN" || pull.headRefOid !== head };
		};
		const { pull, request, moved } = await read();
		if (moved) return false;
		if (request === null) return true;
		const armed = await enabledHead(github, pull, say);
		if (armed === null) {
			say("waiting for GitHub to tell which head its auto-merge was enabled on");
			return false;
		}
		this.record(number, armed);
		if (armed === head) return false;
		const now = await read();
		if (now.moved) return false;
		if (now.request === null) return true;
		// Someone armed it again since: the next pass reads that request.
		if (now.request !== request) return false;
		try {
			await github.graphql(
				"mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }",
				{ id },
			);
		} catch (error) {
			// Someone else turned it off first.
			if (!(error instanceof GitHubGraphQLError) || (await read()).request !== null) throw error;
			return true;
		}
		say(`turned off the auto-merge enabled on ${armed}`);
		return true;
	}

	/**
	 * Record `head` as requested just before its request, so a crash can lose the request but never repeat it. It first
	 * records each head the PR's timeline shows anyone picked, and refuses if `head` is one, even if that pick has
	 * ended. False, recording no `head`, while GitHub cannot tell which head a pick was for.
	 */
	private async claim(
		github: GitHub,
		number: number,
		id: string,
		head: string,
		say: (reason: string) => void,
	): Promise<boolean> {
		const read = async () => {
			const pull = object((await github.graphql(PICKS, { id })).node);
			return { pull, picks: array(object(pull.picks).nodes).map(({ createdAt }) => string(createdAt)) };
		};
		let { pull, picks } = await read();
		if (picks.length > 0) {
			for (const at of new Set(picks)) {
				const picked = await headBefore(github, pull, Date.parse(at), `the head picked at ${at}`, say);
				if (picked === null) return false;
				this.record(number, picked);
			}
			// Reading the activity took time in which someone may have picked it, or taken that pick back.
			const seen = picks.length;
			({ pull, picks } = await read());
			if (picks.length !== seen) return false;
		}
		if (pull.state !== "OPEN" || pull.headRefOid !== head || pull.baseRefName !== this.options.base)
			throw new Refusal("the pull request changed while its landing was requested");
		if (this.requested[number]?.includes(head) || pull.mergeQueueEntry != null || pull.autoMergeRequest != null) {
			this.record(number, head);
			throw new Refusal("its landing was already requested");
		}
		this.record(number, head);
		return true;
	}

	private record(number: number, head: string): void {
		const heads = this.requested[number] ?? [];
		if (heads.includes(head)) return;
		this.requested[number] = [...heads, head];
		this.save();
	}

	private save(): void {
		save(join(this.options.state, DEPENDABOT_STATE), this.requested);
	}

	/** Forget what earlier passes learned of PRs no longer in `open`, but the heads requested only once a PR merges. */
	private async prune(github: GitHub, open: ReadonlySet<number>): Promise<void> {
		for (const memory of [this.settled, this.logged])
			for (const number of memory.keys()) if (!open.has(number)) memory.delete(number);
		for (const number of open) this.closed.delete(number);
		for (const number of Object.keys(this.requested).map(Number)) {
			if (open.has(number) || this.closed.has(number)) continue;
			const path = `${repositoryPath(this.options.repository)}/pulls/${number}`;
			const response = await github.request(path, { allow: [404] });
			if (!response.ok || object(await response.json()).merged !== true) {
				this.closed.add(number);
				continue;
			}
			delete this.requested[number];
			this.save();
		}
	}
}
