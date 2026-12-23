// 지점마다 바뀜 번호를 둔다. 예약이 생기거나 바뀌면 올리고, 앱은 이 번호가 달라졌을 때만 다시 불러온다.
// 서버를 다시 켜면 시작 시각부터 새로 세므로 번호가 겹치지 않는다(앱은 같은지 다른지만 본다).

export class Events {
  private base = Date.now();
  private counters = new Map<number, number>();

  version(branchId: number): number {
    return this.base + (this.counters.get(branchId) ?? 0);
  }

  bump(branchId: number): number {
    const n = (this.counters.get(branchId) ?? 0) + 1;
    this.counters.set(branchId, n);
    return this.base + n;
  }
}
