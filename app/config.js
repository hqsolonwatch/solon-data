// Solon Watch app settings. Fill these in from your Supabase project's API settings.
// Both values are meant to be public. The publishable key (starts with sb_publishable_)
// or the legacy "anon" key only allows what the database's security rules allow:
// each person can see and change only their own rows.
// NEVER put the secret key (sb_secret_...) or the legacy "service_role" key here.
// That one goes in GitHub secrets only.
window.SOLON_CONFIG = {
  SUPABASE_URL: "",        // looks like https://abcdefghijkl.supabase.co
  SUPABASE_ANON_KEY: "",   // the publishable key (sb_publishable_...) or legacy anon key (eyJ...)
  GEOAPIFY_KEY: "064dfc3f66104b99924ad203ee7614a7",        // optional: address suggestions while typing (free at geoapify.com; public key)
  DATA_URL: "../data/"     // where the pipeline's files are, relative to this folder
};
