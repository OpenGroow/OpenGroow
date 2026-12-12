/** "1 content", "3 contents". */
export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
