/** One correlation table per WebView port. Late replies cannot settle a newer request. */
export class Requests<T> {
  private sequence = 0;
  private readonly pending = new Map<
    number,
    {
      resolve: (value: T) => void;
      reject: (error: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  constructor(
    private readonly timeout: number,
    private readonly label: string,
  ) {}
  send(post: (id: number) => void) {
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("Android " + this.label + " request timed out"));
      }, this.timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        post(id);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }
  settle(id: number, read: () => T) {
    const task = this.pending.get(id);
    if (!task) return;
    this.pending.delete(id);
    clearTimeout(task.timer);
    try {
      task.resolve(read());
    } catch (error) {
      task.reject(error);
    }
  }
}
