import type { Report } from "./contract.ts";

type Notice = Report["dispatchNotice"];

// Bound retained messages independently of recorded-event audit. Only the
// latest send in each thread can change its transient dispatch status.
export class Notifications {
  private pending = new Map<string, symbol>();
  private notices = new Map<string, Notice>();
  private active = 0;

  constructor(private publish: (id: string) => void) {}

  get(id: string) {
    return this.notices.get(id);
  }

  forget(id: string) {
    this.pending.delete(id);
    this.notices.delete(id);
  }

  clear() {
    this.pending.clear();
    this.notices.clear();
  }

  start<T>(
    id: string,
    inspect: () => Promise<T>,
    finish: (result?: T) => Notice,
  ) {
    const ticket = Symbol();
    this.pending.set(id, ticket);
    const complete = (result?: T) => {
      if (this.pending.get(id) !== ticket) return;
      this.pending.delete(id);
      const notice = finish(result);
      const previous = this.get(id);
      this.notices.delete(id);
      if (notice) {
        this.notices.set(id, notice);
        if (this.notices.size > 256)
          this.notices.delete(this.notices.keys().next().value!);
      }
      if (notice !== previous) this.publish(id);
    };
    if (this.active >= 4) {
      complete();
      return;
    }
    this.active++;
    void inspect()
      .then(complete, () => complete())
      .finally(() => {
        this.active--;
      })
      .catch(() => {}); // The BB host can disappear while publishing.
  }
}
