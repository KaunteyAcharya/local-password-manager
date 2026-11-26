declare function zxcvbn(password: string, userInputs?: string[]): { score: 0 | 1 | 2 | 3 | 4; guesses_log10: number; feedback: { warning: string; suggestions: string[] } };
export default zxcvbn;
