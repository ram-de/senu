"use client";

/** A tiny client form that POSTs /api/operator/logout and reloads to /login. */
export function LogoutButton() {
  async function logout() {
    await fetch("/api/operator/logout", { method: "POST" });
    window.location.href = "/login";
  }
  return (
    <button
      type="button"
      onClick={logout}
      className="btn"
      style={{ height: 30, fontSize: 11, marginTop: 8 }}
    >
      Sign out
    </button>
  );
}
