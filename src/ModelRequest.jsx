import { useEffect, useState } from "react";
import { supabase } from "./supabase.js";
import { track } from "./analytics.js";

// Shown when a search finds nothing: the visitor names the model and, if they like, leaves a contact,
// so we can add clips and tell them. Rows go to model_requests (supabase/model_requests.sql).
export function ModelRequest({ search, userId }) {
  const guess = search.replace(/#/g, " ").replace(/\s+/g, " ").trim();
  const [model, setModel] = useState(guess);
  const [contact, setContact] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent | error

  // A new search starts a new request.
  useEffect(() => {
    setModel(guess);
    setState("idle");
  }, [guess]);

  async function send(event) {
    event.preventDefault();
    const name = model.trim().slice(0, 100);
    if (!name || state === "sending" || !supabase) return;
    setState("sending");
    const { error } = await supabase.from("model_requests").insert({
      model: name,
      contact: contact.trim().slice(0, 120),
      search: search.trim().slice(0, 200),
      user_id: userId || null,
    });
    if (error) {
      setState("error");
      return;
    }
    track("model_requested", { model: name, with_contact: Boolean(contact.trim()) });
    setState("sent");
  }

  if (state === "sent") {
    return (
      <div className="model-request sent">
        <b>Спасибо! Запрос получен.</b>
        <p>{contact.trim() ? "Напишем вам, когда появятся клипы с " + model.trim() + "." : "Скоро добавим клипы с " + model.trim() + "."}</p>
      </div>
    );
  }

  return (
    <form className="model-request" onSubmit={send}>
      <b>Не нашли свою машину?</b>
      <p>Напишите модель, и мы добавим клипы с ней.</p>
      <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="Модель, например BMW M4 F82" maxLength={100} required aria-label="Модель" />
      <input value={contact} onChange={(e) => setContact(e.target.value)} placeholder="Telegram или email" maxLength={120} aria-label="Контакт" />
      <button type="submit" disabled={state === "sending" || !model.trim()}>{state === "sending" ? "Отправляем…" : "Запросить клипы"}</button>
      {state === "error" && <span className="model-request-error">Не удалось отправить. Попробуйте ещё раз.</span>}
      <small>Контакт нужен только чтобы сообщить о новых клипах.</small>
    </form>
  );
}
