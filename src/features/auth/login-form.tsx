"use client";

import { Activity, Eye, EyeOff } from "lucide-react";
import { useRef, useState } from "react";
import type { FormEvent } from "react";

export function LoginForm() {
  const [visible, setVisible] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const password = useRef<HTMLInputElement>(null);

  async function logIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    const fields = new FormData(event.currentTarget);
    const credentials = { username: fields.get("username"), password: fields.get("password") };
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(credentials),
      });
      if (response.ok) {
        if (password.current) password.current.value = "";
        window.location.replace("/");
        return;
      }
      setError(response.status === 429 ? "Слишком много попыток. Повторите вход позже."
        : response.status === 401 ? "Не удалось войти. Проверьте имя пользователя и пароль." : "Вход временно недоступен.");
    } catch {
      setError("Вход временно недоступен.");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <main className="login-screen">
      <section className="surface login-panel" aria-labelledby="login-heading">
        <div className="login-brand"><Activity size={19} aria-hidden="true" />ShiftLens</div>
        <h1 id="login-heading">Вход в ShiftLens</h1>
        <p id="login-help" className="login-help">Данные для входа выдаёт администратор.</p>
        <form method="post" action="/api/auth/login" onSubmit={logIn} aria-busy={pending} aria-describedby="login-help">
          <label htmlFor="login-name">Имя пользователя</label>
          <input id="login-name" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={48} required />
          <label htmlFor="login-password">Пароль</label>
          <div className="login-password">
            <input id="login-password" ref={password} name="password" type={visible ? "text" : "password"} autoComplete="current-password" maxLength={256} required />
            <button className="icon-button" type="button" aria-pressed={visible} aria-label={visible ? "Скрыть пароль" : "Показать пароль"}
              onClick={() => setVisible(!visible)}>
              {visible ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
            </button>
          </div>
          {error && <p className="login-error" role="alert">{error}</p>}
          <button className="decision-submit" type="submit" disabled={pending}>{pending ? "Выполняется вход…" : "Войти"}</button>
        </form>
      </section>
    </main>
  );
}
