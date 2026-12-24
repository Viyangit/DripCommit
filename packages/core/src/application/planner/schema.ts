import { z } from "zod";

export const VerificationKeySchema = z.enum(["install", "build", "test", "none"]);
