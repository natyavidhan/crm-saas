import { z } from "zod";
import { prisma } from "@/server/db";
import { audit } from "@/server/audit";
import { parseInput } from "@/server/validation";

export const profileSchema = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(100),
  phone: z.string().trim().max(32).optional().or(z.literal("")),
  jobTitle: z.string().trim().max(100).optional().or(z.literal("")),
  timezone: z
    .string()
    .trim()
    .max(64)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Unknown time zone."),
});

export async function getProfile(userId: string) {
  return prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { id: true, name: true, email: true, phone: true, jobTitle: true, timezone: true, createdAt: true, lastLoginAt: true },
  });
}

export async function updateProfile(userId: string, input: unknown) {
  const data = parseInput(profileSchema, input);
  const user = await prisma.user.update({
    where: { id: userId },
    data: { name: data.name, phone: data.phone || null, jobTitle: data.jobTitle || null, timezone: data.timezone },
  });
  await audit({ organizationId: null, userId }, "user.profile_updated", { type: "User", id: userId });
  return user;
}
