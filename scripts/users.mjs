import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { loadEnvFile } from "node:process";
import { databasePath } from "../src/lib/database.ts";
import { openAuthRepository } from "../src/features/auth/repository.ts";
import { ROLES } from "../src/features/auth/permissions.ts";

const [command, username, role, displayName] = process.argv.slice(2);
const usage = "Использование: users bootstrap <имя> <отображаемое имя> | list | create <имя> <роль> <отображаемое имя> | disable <имя> | reset <имя> | role <имя> <роль>";

async function main() {
  if (!["bootstrap", "list", "create", "disable", "reset", "role"].includes(command)
    || (command !== "list" && !username) || (command === "bootstrap" && !role)
    || (["create", "role"].includes(command) && !ROLES.includes(role)) || (command === "create" && !displayName)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Откройте интерактивный терминал для безопасного ввода паролей.");
  for (const file of [".env.local", ".env"]) if (existsSync(file)) loadEnvFile(file);
  const repository = openAuthRepository(databasePath());
  let muted = false;
  const output = new Writable({ write(chunk, encoding, next) {
    if (!muted) process.stdout.write(chunk, encoding);
    next();
  } });
  output.columns = process.stdout.columns;
  const readline = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const cancel = new AbortController();
  readline.on("SIGINT", () => cancel.abort());
  const ask = (question) => readline.question(question, { signal: cancel.signal });

  async function secret(prompt) {
    process.stdout.write(prompt);
    muted = true;
    try {
      return await ask("");
    } finally {
      muted = false;
      process.stdout.write("\n");
    }
  }

  async function newPassword() {
    const password = await secret("Новый пароль: ");
    if (password !== await secret("Повторите пароль: ")) throw new Error("Пароли не совпадают.");
    return password;
  }

  try {
    if (command === "bootstrap") {
      await repository.createUser(username, role, "admin", await newPassword());
    } else {
      const administrator = await ask("Имя администратора: ");
      const actor = await repository.authenticateAdministrator(administrator, await secret("Пароль администратора: "));
      if (!actor) throw new Error("Не удалось подтвердить права администратора.");
      if (command === "list") {
        for (const user of repository.listUsers(actor)) {
          console.log(`${user.username}\t${user.displayName}\t${user.role}\t${user.enabled ? "активна" : "отключена"}`);
        }
        return;
      }
      if (command === "create") await repository.createUser(username, displayName, role, await newPassword(), actor);
      if (command === "disable") repository.disableUser(actor, username);
      if (command === "reset") await repository.resetPassword(actor, username, await newPassword());
      if (command === "role") repository.setRole(actor, username, role);
    }
    console.log("Готово.");
  } finally {
    readline.close();
    repository.close();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "";
  console.error(error?.name === "AbortError" ? "Операция отменена." : /^[А-ЯЁ]/u.test(message) ? message : "Не удалось выполнить операцию.");
  process.exitCode = 1;
});
