let _onTokenStat: ((input: number, output: number, files?: number) => void) | undefined;

export function registerTokenStatHandler(
  handler: (input: number, output: number, files?: number) => void
): void {
  _onTokenStat = handler;
}

export function emitTokenStat(input: number, output: number, files?: number): void {
  _onTokenStat?.(input, output, files);
}
