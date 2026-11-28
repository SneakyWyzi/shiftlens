import "server-only";

import { createAuthHandlers } from "@/features/auth/http";
import { getAuthRepository } from "@/features/auth/runtime";

export const POST = createAuthHandlers(getAuthRepository).logout;
