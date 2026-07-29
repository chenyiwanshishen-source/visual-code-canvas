export function createVisualFreezeMutex() {
  let tail = Promise.resolve();
  return {
    async acquire() {
      let release;
      const current = new Promise((resolve) => {
        release = resolve;
      });
      const previous = tail;
      tail = current;
      await previous;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        release();
      };
    },
  };
}
