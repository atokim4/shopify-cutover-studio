/**
 * Stub of POST https://{shop}/admin/oauth/access_token, grant_type=refresh_token. Port of the stub used for the
 * measured runs. Two models of a refresh token that was already exchanged:
 *   strict: rejected with 401 invalid_grant as soon as it has been exchanged once (seen in community.shopify.dev/t/40675)
 *   grace:  still accepted until the pair it produced has been used (the Token Expiry FAQ wording); every accepted
 *           exchange makes the earlier pairs stale.
 */
export type Model = "strict" | "grace";

interface Pair {
  access: string;
  refresh: string;
  used: boolean;
  exchanged: boolean;
}

export class TokenStub {
  private seq = 0;
  readonly pairs: Pair[] = [{ access: "at_0", refresh: "rt_0", used: false, exchanged: false }];
  calls = 0;
  rejected = 0;

  constructor(readonly model: Model) {}

  get current(): Pair {
    return this.pairs[this.pairs.length - 1]!;
  }

  /** The decision is taken when the request arrives; the caller sleeps for the latency afterwards. */
  exchange(
    refresh: string,
  ): { ok: true; access: string; refresh: string } | { ok: false; error: "invalid_grant" } {
    this.calls++;
    const idx = this.pairs.findIndex((p) => p.refresh === refresh);
    const pair = this.pairs[idx];
    if (!pair) {
      this.rejected++;
      return { ok: false, error: "invalid_grant" };
    }
    const replaced = pair.exchanged || idx < this.pairs.length - 1;
    if (replaced && (this.model === "strict" || this.pairs.slice(idx + 1).some((p) => p.used))) {
      this.rejected++;
      return { ok: false, error: "invalid_grant" };
    }
    pair.exchanged = true;
    this.seq++;
    const next = { access: `at_${this.seq}`, refresh: `rt_${this.seq}`, used: false, exchanged: false };
    this.pairs.push(next);
    return { ok: true, access: next.access, refresh: next.refresh };
  }

  use(access: string): void {
    const p = this.pairs.find((x) => x.access === access);
    if (p) p.used = true;
  }

  /** Would the stored refresh token still be accepted? false = the shop's next refresh fails. */
  accepts(refresh: string): boolean {
    const idx = this.pairs.findIndex((p) => p.refresh === refresh);
    if (idx < 0) return false;
    const replaced = this.pairs[idx]!.exchanged || idx < this.pairs.length - 1;
    if (!replaced) return true;
    return this.model === "grace" && !this.pairs.slice(idx + 1).some((p) => p.used);
  }
}
