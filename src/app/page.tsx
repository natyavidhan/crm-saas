import { redirect } from "next/navigation";
import { getAppSession } from "@/server/auth/session";

export default async function Home() {
  const session = await getAppSession();
  redirect(session ? (session.ctx ? "/overview" : "/onboarding") : "/login");
}
