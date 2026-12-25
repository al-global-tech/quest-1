// The hold token of each PR this host's sessions took, so a session never has to pass its own. Unlike hold-owners.ts's
// telemetry, it is kept without an ingest server and whether or not a process ends with the session.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "@kixel-ai/quest-core/forge";
import { type Calling, callingSession } from "../sys/session";
import { acquire, unlock, waiting } from "../sys/state-io";
import { digest, writeObject } from "../sys/user-config";

/** What a session recorded of its hold on one PR. */
export interface SessionHold {
	/** The hold's token, or null from before the label is added until the hold is won. */
	token: string | null;
	/** What names this session in the claims it posts; null for a hold another session took and handed over. */
	nonce: string | null;
	/** While `token` is null: the last event that had added the label before this session did, or null. */
	after: string | null;
	/** Given to another session, so this one no longer acts on it without the token. */
	handedOff: boolean;
}

/** A session's record of its hold on one PR. */
export interface SessionRecord {
	read(): SessionHold | null;
	save(hold: SessionHold): void;
	drop(): void;
}

/** How long a take may wait for another on this host, which talks to GitHub while it holds the lock. */
const TAKE_TIMEOUT_MS = 120_000;

const directory = (env: NodeJS.ProcessEnv) =>
	join(env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "quest", "session-holds");

const named = ({ owner, repo }: PullRequest) => `${owner}/${repo}`.toLowerCase();

/**
 * The calling session's record of `pull`, or null outside an agent session: every shell there would read as the same
 * one, so each passes its token instead.
 */
export function sessionRecord(
	env: NodeJS.ProcessEnv,
	pull: PullRequest,
	{ harness, session }: Calling = callingSession(env),
): SessionRecord | null {
	if (session === "none") return null;
	const key = { repository: named(pull), number: pull.number, harness, session };
	const path = join(directory(env), `${digest(JSON.stringify(Object.values(key)))}.json`);
	return {
		read: () => {
			try {
				return JSON.parse(readFileSync(path, "utf8")) as SessionHold;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
				throw new Error(`cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
			}
		},
		save: (hold) => writeObject(path, { ...key, ...hold }),
		drop: () => rmSync(path, { force: true }),
	};
}

/** The token of the hold `record` says its session has, or null when it has none or handed it off. */
export function ownToken(record: SessionRecord | null): string | null {
	const hold = record?.read() ?? null;
	return hold === null || hold.handedOff ? null : hold.token;
}

/** Run `take` while no other process on this host takes `pull`. */
export async function takingAlone<T>(env: NodeJS.ProcessEnv, pull: PullRequest, take: () => Promise<T>): Promise<T> {
	const name = `${named(pull)}#${pull.number}`;
	const lock = join(directory(env), `${digest(name)}.lock`);
	mkdirSync(directory(env), { recursive: true, mode: 0o700 });
	const token = await waiting(() => acquire(lock, `taking ${name}`), { timeoutMs: TAKE_TIMEOUT_MS });
	try {
		return await take();
	} finally {
		unlock(lock, token);
	}
}
