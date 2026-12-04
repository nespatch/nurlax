import { useEffect, useRef, useState } from "react";

const NICK = /^[\p{L}\p{N}_.\- ]{2,24}$/u;

export function nicknameOf(user) {
  if (!user) return "";
  const meta = user.user_metadata || {};
  return meta.nickname || meta.full_name || meta.name || (user.email || "").split("@")[0] || "User";
}

export function pictureOf(user) {
  const meta = (user && user.user_metadata) || {};
  return meta.avatar_url || meta.picture || "";
}

// Round avatar: the picture, or the first letter of the name on a gradient.
export function Avatar({ user, picture, name, size = 28 }) {
  const [broken, setBroken] = useState(false);
  if (user) {
    picture = pictureOf(user);
    name = nicknameOf(user);
  }
  const letter = (String(name || "").trim()[0] || "?").toUpperCase();
  if (picture && !broken) {
    return (
      <img
        className="avatar"
        src={picture}
        alt=""
        width={size}
        height={size}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
      />
    );
  }
  return <span className="avatar avatar-letter" style={{ width: size, height: size, fontSize: size * 0.45 }}>{letter}</span>;
}

// Header account control: "Sign in" when signed out; avatar with a menu (nickname, sign out) when signed in.
export function AccountMenu({ supabase, account, onSignIn, onNickname }) {
  const [open, setOpen] = useState(false);
  const [nick, setNick] = useState("");
  const [state, setState] = useState(""); // "", "saving", "saved", or an error message
  const boxRef = useRef(null);

  useEffect(() => {
    if (open) {
      setNick(nicknameOf(account));
      setState("");
    }
  }, [open, account]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event) => {
      if (event.type === "keydown" && event.key !== "Escape") return;
      if (event.type === "pointerdown" && boxRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  if (!account) {
    return <button className="top-link sign-in" type="button" onClick={onSignIn}>Sign in</button>;
  }

  const value = nick.trim();
  const changed = value !== nicknameOf(account);
  const valid = NICK.test(value);

  async function save(event) {
    event.preventDefault();
    if (!supabase || !changed) return;
    if (!valid) {
      setState("2–24 letters, numbers, spaces, _ . -");
      return;
    }
    setState("saving");
    const { error } = await supabase.auth.updateUser({ data: { nickname: value } });
    if (error) {
      setState(error.message);
      return;
    }
    // The public copy that other people see next to your clips.
    const { error: profileError } = await supabase
      .from("profiles")
      .upsert({ id: account.id, nickname: value, avatar_url: pictureOf(account) || null, updated_at: new Date().toISOString() });
    if (profileError) {
      setState("Saved to your account, but not to your public profile: " + profileError.message);
      return;
    }
    onNickname?.(account.id, value);
    setState("saved");
  }

  async function signOut() {
    setOpen(false);
    await supabase?.auth.signOut();
  }

  return (
    <div className="account" ref={boxRef}>
      <button
        className="account-button"
        type="button"
        aria-label="Account"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar user={account} />
      </button>
      {open && (
        <div className="account-menu" role="dialog" aria-label="Account">
          <div className="account-who">
            <Avatar user={account} size={40} />
            <div>
              <strong>{nicknameOf(account)}</strong>
              <small>{account.email}</small>
            </div>
          </div>
          <form className="account-nick" onSubmit={save}>
            <label htmlFor="account-nick">Nickname</label>
            <div>
              <input
                id="account-nick"
                value={nick}
                maxLength={24}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => { setNick(event.target.value); setState(""); }}
              />
              <button type="submit" disabled={!changed || state === "saving"}>
                {state === "saving" ? "Saving…" : "Save"}
              </button>
            </div>
            {state === "saved" && <small className="account-ok">Saved</small>}
            {state && state !== "saving" && state !== "saved" && <small className="export-error">{state}</small>}
          </form>
          <button className="account-out" type="button" onClick={signOut}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 17l-5-5 5-5" /><path d="M5 12h11" /></svg>
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
