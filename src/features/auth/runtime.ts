import "server-only";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { databasePath } from "@/lib/database";
import { openAuthRepository } from "./repository";
import { accessScope, requestToken } from "./request-policy";

let repository: ReturnType<typeof openAuthRepository> | undefined;

export function getAuthRepository() {
  repository ??= openAuthRepository(databasePath());
  return repository;
}

export async function currentUser() {
  const requestHeaders = await headers();
  const scope = accessScope(requestHeaders);
  const token = scope && requestToken(requestHeaders, scope);
  return token ? getAuthRepository().getSession(token) : null;
}

export async function requireUser() {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}
