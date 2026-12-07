import NextAuth, { CredentialsSignin, type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { z } from "zod";
import { prisma } from "@/server/db";
import { AuthFailure, SESSION_MAX_AGE_SECONDS, authenticate, validateSession } from "@/server/services/auth.service";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { normalizeEmail } from "@/lib/utils-shared";

declare module "next-auth" {
  interface Session {
    sid: string;
    orgId: string | null;
    user: { id: string } & DefaultSession["user"];
  }
  interface User {
    sid?: string;
    orgId?: string | null;
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    uid?: string;
    sid?: string;
    orgId?: string | null;
  }
}

class LoginError extends CredentialsSignin {
  constructor(code: string) {
    super();
    this.code = code;
  }
}

const credentialsSchema = z.object({
  email: z.string().trim().min(3).max(320),
  password: z.string().min(1).max(256),
});

export const { handlers, auth, signIn, signOut, unstable_update } = NextAuth({
  trustHost: true,
  session: { strategy: "jwt", maxAge: SESSION_MAX_AGE_SECONDS },
  pages: { signIn: "/login", error: "/login" },
  providers: [
    Credentials({
      credentials: { email: { type: "email" }, password: { type: "password" } },
      async authorize(raw, request) {
        const parsed = credentialsSchema.safeParse(raw);
        if (!parsed.success) throw new LoginError("invalid_credentials");
        const headers = request?.headers ?? new Headers();
        const ip = clientIp(headers);
        const email = normalizeEmail(parsed.data.email) ?? "";

        const [byIp, byEmail] = await Promise.all([
          rateLimit(`login:ip:${ip}`, 30, 15 * 60),
          rateLimit(`login:email:${email}`, 10, 15 * 60),
        ]);
        if (!byIp.allowed || !byEmail.allowed) throw new LoginError("rate_limited");

        try {
          const result = await authenticate(email, parsed.data.password, {
            ip,
            userAgent: headers.get("user-agent") ?? undefined,
          });
          return {
            id: result.user.id,
            email: result.user.email,
            name: result.user.name,
            image: result.user.image,
            sid: result.sessionId,
            orgId: result.organizationId,
          };
        } catch (error) {
          if (error instanceof AuthFailure) throw new LoginError(error.code);
          throw error;
        }
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user, trigger, session }) {
      if (user) {
        token.uid = user.id;
        token.sid = user.sid;
        token.orgId = user.orgId ?? null;
        return token;
      }
      if (!token.uid || !token.sid) return null;
      // Every request re-validates the server-side session so revocation is immediate.
      if (!(await validateSession(token.sid, token.uid))) return null;

      if (trigger === "update" && session && typeof session === "object" && "orgId" in session) {
        const requested = (session as { orgId?: unknown }).orgId;
        if (typeof requested === "string") {
          const membership = await prisma.membership.findFirst({
            where: {
              userId: token.uid,
              organizationId: requested,
              status: "ACTIVE",
              organization: { status: "ACTIVE" },
            },
            select: { organizationId: true },
          });
          if (membership) {
            token.orgId = membership.organizationId;
            await prisma.$transaction([
              prisma.user.update({ where: { id: token.uid }, data: { lastActiveOrgId: membership.organizationId } }),
              prisma.userSession.update({ where: { id: token.sid }, data: { organizationId: membership.organizationId } }),
            ]);
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      session.user.id = token.uid!;
      session.sid = token.sid!;
      session.orgId = token.orgId ?? null;
      return session;
    },
  },
});
