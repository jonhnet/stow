export function rootAndWait(adb: (...args: string[]) => string, options?: {
  timeout?: number;
  now?: () => number;
  pause?: (ms: number) => Promise<void>;
}): Promise<void>;
