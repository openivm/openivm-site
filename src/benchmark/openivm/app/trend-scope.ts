export const windowCommits = <T,>(commits: T[], limit?: number) => limit === undefined ? commits : commits.slice(-limit);
