import { useState } from "react";
import { track } from "./analytics.js";
import { authorHref } from "./share.jsx";
import { SignInSheet } from "./SignInSheet.jsx";

// Phones only (see index.css): Home and Profile at the bottom of the screen.
// active: "home" | "profile" | "". onHome: called instead of loading the home page when it is already open.
export function BottomBar({ account, active = "", onHome }) {
  const [signIn, setSignIn] = useState(false);

  function home(event) {
    track("tab_clicked", { tab: "home" });
    if (!onHome) return;
    event.preventDefault();
    onHome();
  }

  function profile(event) {
    track("tab_clicked", { tab: "profile", signed_in: Boolean(account) });
    if (account) return;
    event.preventDefault();
    setSignIn(true);
  }

  return (
    <>
      <nav className="bottom-bar" aria-label="Main">
        <a href="/" className={active === "home" ? "active" : ""} aria-current={active === "home" ? "page" : undefined} onClick={home}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11 12 4l8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z" /></svg>
          <span>Home</span>
        </a>
        <a href={account ? authorHref(account.id) : "/?u=me"} className={active === "profile" ? "active" : ""} aria-current={active === "profile" ? "page" : undefined} onClick={profile}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></svg>
          <span>Profile</span>
        </a>
      </nav>
      {signIn && <SignInSheet returnTo={window.location.origin + "/?u=me"} onClose={() => setSignIn(false)} />}
    </>
  );
}
