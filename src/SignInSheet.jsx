import { useState } from "react";
import { supabase } from "./supabase.js";

// Google sign-in dialog. The page returns to the current URL after sign-in.
export function SignInSheet({ message = "", onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(supabase ? message : "Sign-in is not connected yet.");

  async function continueWithGoogle() {
    setBusy(true);
    setError("");
    const { error: failure } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: window.location.href },
    });
    if (failure) {
      setBusy(false);
      setError(failure.message);
    }
  }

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
