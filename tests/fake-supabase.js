// A pretend Supabase for the tests: same calls, but the data comes from window.__FX.
// It never talks to the real database.
(() => {
  const F = window.__FX;
  const like = (p) =>
    new RegExp(
      "^" +
        p.replace(/[.+^${}()|[\]\\*?]/g, "\\$&").replace(/%/g, "[\\s\\S]*") +
        "$",
      "i",
    );
  class Q {
    constructor(t) {
      this.t = t;
      this.r = (F.tables[t] || []).slice();
      this.o = {};
    }
    select(c, o) {
      this.o = o || {};
      return this;
    }
    upsert(r) {
      this.op = "ins";
      this.rows = [].concat(r);
      return this;
    }
    insert(r) {
      this.op = "ins";
      this.rows = [].concat(r);
      return this;
    }
    update(p) {
      this.op = "upd";
      this.p = p;
      return this;
    }
    delete() {
      this.op = "del";
      return this;
    }
    order(k, o) {
      const a = o && o.ascending === false ? -1 : 1;
      // As in the real database, a second order() only decides between equal ones.
      const by = (x, y) => (x[k] > y[k] ? 1 : x[k] < y[k] ? -1 : 0) * a, first = this.by;
      this.by = first ? (x, y) => first(x, y) || by(x, y) : by;
      this.r.sort(this.by);
      return this;
    }
    eq(k, v) {
      this.r = this.r.filter((x) => String(x[k]) === String(v));
      return this;
    }
    in(k, v) {
      this.r = this.r.filter((x) => v.includes(x[k]));
      return this;
    }
    gte(k, v) {
      this.r = this.r.filter((x) => new Date(x[k]) >= new Date(v));
      return this;
    }
    lt(k, v) {
      this.r = this.r.filter((x) => new Date(x[k]) < new Date(v));
      return this;
    }
    gt() {
      return this;
    }
    lte(k, v) {
      this.r = this.r.filter((x) => new Date(x[k]) <= new Date(v));
      return this;
    }
    ilike(k, p) {
      const z = like(p);
      this.r = this.r.filter((x) => z.test(x[k] || ""));
      return this;
    }
    is(k, v) {
      this.r = this.r.filter((x) => (x[k] ?? null) === v);
      return this;
    }
    not(k, op, p) {
      if (op === "imatch") {
        const z = new RegExp(p.replace(/\\[mM]/g, "\\b"), "i");
        this.r = this.r.filter((x) => !z.test(x[k] || ""));
        return this;
      }
      const z = like(String(p));
      this.r = this.r.filter((x) =>
        op === "ilike" ? !z.test(x[k] || "") : x[k] != null,
      );
      return this;
    }
    or(s) {
      const c = s.split(",").map((x) => {
        const im = x.match(/^(\w+)\.imatch\.(.*)$/);
        if (im)
          return [im[1], new RegExp(im[2].replace(/\\[mM]/g, "\\b"), "i")];
        const m = x.match(/^(\w+)\.ilike\.(.*)$/);
        return m ? [m[1], like(m[2])] : [x.split(".")[0], null];
      });
      this.r = this.r.filter((x) =>
        c.some(([k, z]) =>
          z ? z.test(x[k] || "") : x[k] == null || x[k] === "",
        ),
      );
      return this;
    }
    limit(n) {
      this.n = [0, n];
      return this;
    }
    range(a, b) {
      this.n = [a, b + 1];
      return this;
    }
    maybeSingle() {
      this.one = 1;
      return this;
    }
    single() {
      this.one = 1;
      return this;
    }
    then(a, b) {
      // Tests can switch these on: no internet, or a database that says no to deleting (it gives no error).
      if (F.offline)
        return Promise.resolve({ data: null, error: { message: "Failed to fetch" } }).then(a, b);
      if (F.refuseDelete && this.op === "del") this.r = [];
      if (this.op) {
        const T = (F.tables[this.t] = F.tables[this.t] || []);
        if (this.op === "ins")
          this.rows.forEach((x) =>
            T.unshift({
              id: x.id || Math.random().toString(36).slice(2),
              created_at: new Date().toISOString(),
              ...x,
            }),
          );
        else if (this.op === "upd")
          this.r.forEach((x) => Object.assign(x, this.p));
        else F.tables[this.t] = T.filter((x) => !this.r.includes(x));
        window.__w = (window.__w || []).concat(this.op + " " + this.t);
        return Promise.resolve({
          error: null,
          data: this.op === "ins" ? this.rows : this.r,
        }).then(a, b);
      }
      const count = this.r.length;
      let d = this.n ? this.r.slice(...this.n) : this.r;
      if (this.o.head) d = null;
      if (this.one) d = d[0] || null;
      return Promise.resolve(
        this.w ? { error: null, data: null } : { data: d, error: null, count },
      ).then(a, b);
    }
  }
  const s = F.user ? { user: F.user, access_token: "x" } : null;
  window.supabase = {
    createClient: () => ({
      auth: {
        // F.noServer: signed in, but the server that renews the sign-in cannot be reached.
        getSession: async () =>
          F.noServer
            ? { data: { session: null }, error: { name: "AuthRetryableFetchError", message: "Failed to fetch" } }
            : { data: { session: s }, error: null },
        onAuthStateChange(f) {
          (window.__listeners = window.__listeners || []).push(f);
        },
        signOut: async () => ({}),
        signInWithOAuth: async (o) => { window.__signIn = o; return {}; },
        // The right code is 482913; blocked@example.com asks too often.
        signInWithOtp: async (o) => {
          (window.__codes = window.__codes || []).push(o);
          return o.email === "blocked@example.com"
            ? { data: null, error: { status: 429, code: "over_email_send_rate_limit" } }
            : { data: { user: null, session: null }, error: null };
        },
        verifyOtp: async (o) =>
          o.token === "482913" && o.type === "email"
            ? { data: { session: { user: { id: "u9", email: o.email } } }, error: null }
            : { data: { session: null }, error: { status: 403, code: "otp_expired" } },
      },
      from: (t) => new Q(t),
      rpc: async (f) => ({
        data:
          f === "admin_refund_agreements"
            ? [
                {
                  email: "sam@example.com",
                  product: "cv_pro",
                  agreed_at: new Date().toISOString(),
                  created_at: new Date().toISOString(),
                  wording: "I agree",
                },
              ]
            : f === "report_job" || f === "count_apply_click"
              ? null
              : f === "apply_click_summary"
                ? {
                    today: { total: 0, top: [] },
                    week: { total: 0, top: [] },
                    month: { total: 0, top: [] },
                  }
                : F.sales,
        error: null,
      }),
      functions: {
        invoke: async (n) =>
          n === "cv-analyser" && F.cvfail
            ? {
                data: {
                  success: false,
                  error: "AI processing failed. Please try again.",
                },
                error: null,
              }
            : n === "cv-analyser"
              ? { data: { success: true, analysis: F.cv }, error: null }
              : {
                  data: {
                    error:
                      "Payments are not available yet. Please try again later.",
                  },
                  error: null,
                },
      },
    }),
  };
  const of = window.fetch;
  window.fetch = (u, o) =>
    String(u).includes("admin-users")
      ? Promise.resolve(new Response(JSON.stringify({ users: F.users })))
      : of(u, o);
})();
