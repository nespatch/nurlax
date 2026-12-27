import { useState } from "react";
import { supabase } from "./supabase.js";

// Starts Google sign-in. After it the page returns to returnTo, or to the current URL.
export function useGoogleSignIn({ message = "", returnTo } = {}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(supabase ? message : "Sign-in is not connected yet.");

  async function continueWithGoogle() {
    setBusy(true);
    setError("");
    const { error: failure } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: returnTo || window.location.href },
    });
    if (failure) {
      setBusy(false);
      setError(failure.message);
    }
  }

  return { busy, error, continueWithGoogle };
}

// Google sign-in dialog.
export function SignInSheet({ message = "", returnTo, onClose }) {
  const { busy, error, continueWithGoogle } = useGoogleSignIn({ message, returnTo });

  return (
    <div className="export-sheet" role="presentation" onClick={() => { if (!busy) onClose(); }}>
      <div className="export-card" onClick={(event) => event.stopPropagation()}>
        <h2>Sign in</h2>
        <p>Use Google. The first time this creates your account.</p>
        {error && <p className="export-error">{error}</p>}
        <div className="export-actions">
          <button type="button" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="export" type="button" onClick={continueWithGoogle} disabled={busy || !supabase}>Continue with Google</button>
        </div>
      </div>
    </div>
  );
}
