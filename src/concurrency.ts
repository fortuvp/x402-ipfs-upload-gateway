export class RejectingSemaphore {
  private active = 0;

  constructor(private readonly maxActive: number) {}

  tryAcquire(): (() => void) | undefined {
    if (this.active >= this.maxActive) return undefined;
    this.active += 1;

    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
    };
  }

  current(): number {
    return this.active;
  }
}
