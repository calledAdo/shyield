export class PageLifecycle {
  private cleanup?: () => void;

  replace(cleanup?: () => void): void {
    this.cleanup?.();
    this.cleanup = cleanup;
  }

  clear(): void {
    this.replace();
  }
}
