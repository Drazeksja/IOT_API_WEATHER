import { createClient } from "@supabase/supabase-js";
import { SUPABASE_URL, SUPABASE_ANON_KEY } from "./config.js";

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error("Supabase configuration missing. Update app.json");
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);



