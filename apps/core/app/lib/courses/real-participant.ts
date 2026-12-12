/** Scope human-facing queries before counting or paging; never use for learner authorization. */
export const REAL_PARTICIPANT_WHERE = { isTestStudent: false } as const;
