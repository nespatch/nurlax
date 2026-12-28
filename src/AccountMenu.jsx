import { useEffect, useRef, useState } from "react";
import { authorHref } from "./share.jsx";
import { t } from "./i18n.js";

const NICK = /^[\p{L}\p{N}_.\- ]{2,24}$/u;

export function nicknameOf(user) {
  if (!user) return "";
  const meta = user.user_metadata || {};
  return meta.nickname || meta.full_name || meta.name || (user.email || "").split("@")[0] || t("User", "Пользователь");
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

// Header account control: "Sign in" when signed out; avatar with a menu (page, nickname, sign out) when signed in.
// On phones it is always a round button, and the menu is a sheet at the bottom of the screen (see index.css).
export function AccountMenu({ supabase, account, onSignIn, onNickname }) {
  const [open, setOpen] = useState(false);
  const [nick, setNick] = useState("");
  const [state, setState] = useState(""); // "", "saving", "saved", or an error message
  const boxRef = useRef(null);
  const menuRef = useRef(null);
  const swipeRef = useRef(null); // where a downward swipe on the sheet began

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
    return (
      <button className="top-link sign-in" type="button" aria-label={t("Sign in", "Войти")} onClick={onSignIn}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></svg>
        <span>{t("Sign in", "Войти")}</span>
      </button>
    );
  }

  const value = nick.trim();
  const changed = value !== nicknameOf(account);
  const valid = NICK.test(value);

  async function save(event) {
    event.preventDefault();
    if (!supabase || !changed) return;
    if (!valid) {
      setState(t("2–24 letters, numbers, spaces, _ . -", "2–24 символа: буквы, цифры, пробел, _ . -"));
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
      setState(t("Saved to your account, but not to your public profile: ", "Сохранено в аккаунте, но не в публичном профиле: ") + profileError.message);
      return;
    }
    onNickname?.(account.id, value);
    setState("saved");
  }

  // Phones: the sheet follows the finger down and closes after a long enough swipe.
  function onTouchStart(event) {
    const sheet = matchMedia("(max-width: 639px)").matches && !event.target.closest("input");
    swipeRef.current = sheet ? event.touches[0].clientY : null;
  }

  function onTouchMove(event) {
    if (swipeRef.current == null) return;
    const down = Math.max(0, event.touches[0].clientY - swipeRef.current);
    menuRef.current.style.transform = down ? `translateY(${down}px)` : "";
  }

  function onTouchEnd(event) {
    if (swipeRef.current == null) return;
    const down = event.changedTouches[0].clientY - swipeRef.current;
    swipeRef.current = null;
    if (event.type === "touchend" && down > 70) setOpen(false);
    else menuRef.current.style.transform = "";
  }

  async function signOut() {
    setOpen(false);
    await supabase?.auth.signOut();
  }

  return (
    <div className="account ph-no-capture" ref={boxRef}>
      <button
        className="account-button"
        type="button"
        aria-label={t("Account", "Аккаунт")}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Avatar user={account} />
      </button>
      {open && (
        <>
        <div className="account-shade" onClick={() => setOpen(false)} />
        <div
          className="account-menu"
          ref={menuRef}
          role="dialog"
          aria-label={t("Account", "Аккаунт")}
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
          onTouchCancel={onTouchEnd}
        >
          <div className="account-who">
            <Avatar user={account} size={40} />
            <div>
              <strong>{nicknameOf(account)}</strong>
              <small>{account.email}</small>
            </div>
          </div>
          <a className="account-page" href={authorHref(account.id)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.8" /><path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" /></svg>
            {t("My page", "Моя страница")}
          </a>
          <form className="account-nick" onSubmit={save}>
            <label htmlFor="account-nick">{t("Nickname", "Никнейм")}</label>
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
                {state === "saving" ? t("Saving…", "Сохраняем…") : t("Save", "Сохранить")}
              </button>
            </div>
            {state === "saved" && <small className="account-ok">{t("Saved", "Сохранено")}</small>}
            {state && state !== "saving" && state !== "saved" && <small className="export-error">{state}</small>}
          </form>
          <button className="account-out" type="button" onClick={signOut}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3" /><path d="M10 17l-5-5 5-5" /><path d="M5 12h11" /></svg>
            {t("Sign out", "Выйти")}
          </button>
        </div>
        </>
      )}
    </div>
  );
}
