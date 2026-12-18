const os = require("node:os");
const path = require("node:path");

module.exports = {
    mode: "development",
    devtool: false,
    entry: path.resolve(__dirname, "entry.js"),
    output: {
        path: path.join(os.tmpdir(), "cocreate-elements-browser"),
        filename: "fixture.js",
        clean: true
    },
    module: {
        rules: [{
            test: /\.js$/,
            exclude: /node_modules/,
            use: { loader: "esbuild-loader", options: { loader: "js", target: "es2022" } }
        }]
    },
    resolve: {
        extensions: [".js"],
        alias: { "@cocreate/actions$": path.resolve(__dirname, "../../src/actions.js"), "@cocreate/element-prototype$": path.resolve(__dirname, "../../src/prototype/index.js") }
    },
    performance: { hints: false }
};
