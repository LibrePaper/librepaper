import { createReadStream } from "node:fs";
import { viteSingleFile } from "vite-plugin-singlefile";

export default {
  base: "./",
  plugins: [viteSingleFile(), {
    name: "standalone-native-typst",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.url !== "/typst.wasm" || !["GET", "HEAD"].includes(request.method)) return next();
        response.setHeader("Content-Type", "application/wasm");
        if (request.method === "HEAD") { response.end(); return; }
        const stream = createReadStream(new URL("../../web/wasm/typst.wasm", import.meta.url));
        stream.on("error", () => { response.statusCode = 404; response.end(); });
        stream.pipe(response);
      });
    },
  }],
};
