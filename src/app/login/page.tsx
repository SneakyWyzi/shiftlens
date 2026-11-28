import { Suspense } from "react";
import { redirect } from "next/navigation";
import { LoginForm } from "@/features/auth/login-form";
import { currentUser } from "@/features/auth/runtime";

export default function LoginPage() {
  return <Suspense><LoginScreen /></Suspense>;
}

async function LoginScreen() {
  if (await currentUser()) redirect("/");
  return <LoginForm />;
}
