// Bound how often and how widely callers reach ClickHouse: share reads that repeat, and queue those that differ.

/** Reads shared by key. */
export interface Memo<T> {
	/** The kept result, or the running load's, or that of a new `load`. */
	get(key: string, load: () => Promise<T>): Promise<T>;
	/** As {@link Memo.get}, but replace the kept result, which `get` still answers with until it expires. */
	refresh(key: string, load: () => Promise<T>): Promise<T>;
}

/**
 * Run one load per key at a time and keep its result for `ttl` milliseconds, for the `max` most recently used keys.
 * A failed load, or one whose result `keep` refuses, is shared only by the callers already waiting for it.
 */
export function memo<T>(options: {
	ttl: number;
	max: number;
	keep?: (result: T) => boolean;
	now?: () => number;
}): Memo<T> {
	const { ttl, max, keep = () => true, now = Date.now } = options;
	type Entry = { kept?: { result: T; expires: number }; running?: Promise<T> };
	const entries = new Map<string, Entry>();
	const use = (key: string): Entry => {
		const entry = entries.get(key) ?? {};
		// A Map iterates in insertion order, so the first key is the least recently used.
		entries.delete(key);
		entries.set(key, entry);
		if (entries.size > max) entries.delete(entries.keys().next().value!);
		return entry;
	};
	const refresh = (key: string, load: () => Promise<T>) => {
		const entry = use(key);
		entry.running ??= (async () => {
			try {
				const result = await load();
				entry.kept = keep(result) ? { result, expires: now() + ttl } : undefined;
				return result;
			} catch (error) {
				entry.kept = undefined;
				throw error;
			} finally {
				entry.running = undefined;
				if (!entry.kept && entries.get(key) === entry) entries.delete(key);
			}
		})();
		return entry.running;
	};
	return {
		get: async (key, load) => {
			const { kept } = use(key);
			return kept && now() < kept.expires ? kept.result : refresh(key, load);
		},
		refresh,
	};
}

/** Run at most `slots` of the work given to it at once, the rest in arrival order. */
export function limiter(slots: number): <T>(work: () => Promise<T>) => Promise<T> {
	let available = slots;
	const waiting: (() => void)[] = [];
	return async (work) => {
		if (available) available--;
		else await new Promise<void>((resolve) => waiting.push(resolve));
		try {
			return await work();
		} finally {
			// Hand the slot straight to the next in line, so no new caller overtakes it.
			const next = waiting.shift();
			if (next) next();
			else available++;
		}
	};
}
