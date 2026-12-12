/** Keep one read per order in flight and combine refreshes into one follow-up. */
export function createOrderReadQueue<T>(read: (input: { orderId: number }) => Promise<T>) {
  type Queued = {
    revision: string;
    promise: Promise<T>;
    start: (revision: string) => void;
  };
  type Entry = { revision: string; promise: Promise<T>; queued?: Queued };
  const active = new Map<number, Entry>();

  function start(orderId: number, revision: string): Promise<T> {
    const promise = Promise.resolve().then(() => read({ orderId }));
    const entry: Entry = { revision, promise };
    active.set(orderId, entry);
    const finish = () => {
      const queued = entry.queued;
      if (queued) queued.start(queued.revision);
      else active.delete(orderId);
    };
    void promise.then(finish, finish);
    return promise;
  }

  return (orderId: number, revision: string): Promise<T> => {
    const entry = active.get(orderId);
    if (!entry) return start(orderId, revision);
    if (entry.queued) {
      entry.queued.revision = revision;
      return entry.queued.promise;
    }
    if (entry.revision === revision) return entry.promise;

    let startQueued!: Queued['start'];
    const promise = new Promise<T>((resolve, reject) => {
      startQueued = (nextRevision) => { void start(orderId, nextRevision).then(resolve, reject); };
    });
    entry.queued = { revision, promise, start: startQueued };
    return promise;
  };
}
