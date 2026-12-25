import { expect, test } from "bun:test";
import { limiter, memo } from "../src/shared/coalesce";

test("a refresh leaves the kept result readable until it lands, and drops it when it fails", async () => {
	let at = 0;
	const shared = memo<string>({ ttl: 10, max: 4, now: () => at });
	const never = () => Promise.reject(new Error("loaded again"));
	await shared.get("a", async () => "old");
	const next = Promise.withResolvers<string>();
	const refreshed = shared.refresh("a", () => next.promise);
	expect(await shared.get("a", never)).toBe("old");
	// Once the old result expires, callers wait for the refresh instead of loading beside it.
	at = 10;
	const waiting = shared.get("a", never);
	next.resolve("new");
	expect(await Promise.all([refreshed, waiting])).toEqual(["new", "new"]);
	expect(await shared.get("a", never)).toBe("new");
	await expect(shared.refresh("a", () => Promise.reject(new Error("down")))).rejects.toThrow("down");
	expect(await shared.get("a", async () => "recovered")).toBe("recovered");
});

test("a refused result answers its waiting callers and is then loaded again", async () => {
	const shared = memo<number | null>({ ttl: 10, max: 4, keep: (result) => result !== null });
	const missing = Promise.withResolvers<null>();
	const waiting = [shared.get("a", () => missing.promise), shared.get("a", async () => 1)];
	missing.resolve(null);
	expect(await Promise.all(waiting)).toEqual([null, null]);
	expect(await shared.get("a", async () => 1)).toBe(1);
});

test("the least recently used key gives way, even while others are loading", async () => {
	const shared = memo<string>({ ttl: 10, max: 2, now: () => 0 });
	const slow = Promise.withResolvers<string>();
	const first = shared.get("a", () => slow.promise);
	await shared.get("b", async () => "b");
	await shared.get("c", async () => "c");
	// "a" was evicted mid-load: its caller is still answered, and its late result replaces nothing newer.
	expect(await shared.get("a", async () => "newer")).toBe("newer");
	slow.resolve("late");
	expect(await first).toBe("late");
	expect(await shared.get("a", async () => "again")).toBe("newer");
	expect(await shared.get("b", async () => "reloaded")).toBe("reloaded");
});

test("a limiter runs queued work in order as slots free, failures included", async () => {
	const run = limiter(2);
	const started: number[] = [];
	const gates = Array.from({ length: 4 }, () => Promise.withResolvers<void>());
	const work = gates.map(({ promise }, i) =>
		run(() => {
			started.push(i);
			return promise;
		}),
	);
	expect(started).toEqual([0, 1]);
	gates[1]!.reject(new Error("failed"));
	await expect(work[1]).rejects.toThrow("failed");
	expect(started).toEqual([0, 1, 2]);
	for (const gate of gates) gate.resolve();
	await Promise.all([work[0], work[2], work[3]]);
	expect(started).toEqual([0, 1, 2, 3]);
});
