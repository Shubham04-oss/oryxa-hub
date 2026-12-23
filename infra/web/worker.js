// Cloudflare serves the web app's files by itself. A path that is not a file is one of the app's own
// pages, so it gets index.html and the app's router takes over.
export default {
  fetch: (request, env) => env.ASSETS.fetch(new URL("/", request.url)),
};
