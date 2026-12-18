import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  testers: defineTable({
    email: v.string(),
    platform: v.optional(v.string()),
    signups: v.number(),
    firstSeen: v.number(),
    lastSeen: v.number(),
  }).index("by_email", ["email"]),
});
