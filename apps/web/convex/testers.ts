import { mutationGeneric as mutation } from "convex/server";
import { v } from "convex/values";

// Only the website's server knows TESTERS_SECRET, so nobody can call this
// mutation straight from the browser. There is deliberately no query: read
// the list in the Convex dashboard.
export const add = mutation({
  args: {
    secret: v.string(),
    email: v.string(),
    platform: v.optional(v.string()),
  },
  handler: async (ctx, { secret, email, platform }) => {
    const expected = process.env.TESTERS_SECRET;
    if (!expected || secret !== expected) throw new Error("Not allowed");
    const now = Date.now();
    const existing = await ctx.db
      .query("testers")
      .withIndex("by_email", (q) => q.eq("email", email))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, {
        signups: existing.signups + 1,
        lastSeen: now,
        platform: platform ?? existing.platform,
      });
      return;
    }
    await ctx.db.insert("testers", {
      email,
      platform,
      signups: 1,
      firstSeen: now,
      lastSeen: now,
    });
  },
});
