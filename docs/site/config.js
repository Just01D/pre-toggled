// Site settings for the Pre-Toggled judges' site. Change them here, in one place.
// - youtubeId: the demo video's YouTube id (the part after "watch?v="). Leave "" to show the "video coming" card.
// - repoUrl / siteUrl: where the code and this site live.
// - recountCommand: the no-key command that recounts the results from the logs.
// The pages read this file when they load, and scripts/site/build-site.mjs reads it when it builds them.
// Keep it valid JSON inside the braces (double quotes, no trailing commas).
window.SITE_CONFIG = {
  "youtubeId": "_sQp6GE8zxA",
  "repoUrl": "https://github.com/Just01D/pre-toggled",
  "siteUrl": "https://just01d.github.io/pre-toggled/",
  "branch": "main",
  "recountCommand": "node scripts/recount.mjs"
};
