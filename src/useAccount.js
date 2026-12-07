import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { identify, resetIdentity, track } from "./analytics.js";

// The signed-in Supabase user (or null) and whether the session check has finished. Also keeps analytics identity in step.
export function useAccount() {
  const [account, setAccount] = useState(null);
  const [ready, setReady] = useState(!supabase);

  useEffect(() => {
    if (!supabase) return undefined;
    let alive = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!alive) return;
      setAccount(data.session?.user ?? null);
      setReady(true);
      if (data.session?.user) identify(data.session.user.id);
    });
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setAccount(session?.user ?? null);
      setReady(true);
      if (event === "SIGNED_IN" && session?.user) {
        identify(session.user.id);
        const seen = "ph-signed-in:" + session.user.id;
        if (!sessionStorage.getItem(seen)) {
          sessionStorage.setItem(seen, "1");
          track("signed_in");
        }
      }
      if (event === "SIGNED_OUT") {
        track("signed_out");
        resetIdentity();
        Object.keys(sessionStorage).filter((item) => item.startsWith("ph-signed-in:")).forEach((item) => sessionStorage.removeItem(item));
      }
    });
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);

  return { account, ready };
}
