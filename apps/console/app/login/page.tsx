"use client";

import { useState } from "react";

/**
 * Operator login (build #5). Posts the shared OPERATOR_TOKEN to
 * /api/operator/login; on success the server sets the httpOnly session cookie
 * and we navigate to the overview. UNGATED page (middleware exempts /login).
 */
export default function LoginPage() {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch("/api/operator/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (res.ok) {
      window.location.href = "/";
      return;
    }
    const body = await res.json().catch(() => ({}));
    setError(
      body?.reason === "missing_token"
        ? "Enter the operator token."
        : "Invalid operator token.",
    );
    setBusy(false);
  }

  return (
    <div className="login-wrap">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
            <circle cx="8" cy="8" r="6.4" fill="none" stroke="#1A1714" strokeWidth="1.4" />
            <circle cx="8" cy="8" r="2" fill="#1A1714" />
          </svg>
          Senu ops
        </div>
        <div className="login-sub">admin.senulabs.ai — operator sign-in</div>
        {error && <div className="form-err">{error}</div>}
        <div className="field">
          <label htmlFor="token">Operator token</label>
          <input
            id="token"
            type="password"
            autoComplete="off"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="••••••••••••"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
