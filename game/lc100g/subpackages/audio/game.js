var global = (function() {
    return this
})();
if (!global && typeof GameGlobal !== 'undefined') global = GameGlobal;
var pluginInfoMap = {};;
global.requirePlugin = global.requirePlugin || function(path) {
    var position = path.indexOf('/');
    var alias = '';
    var pagePath = '';
    if (position !== -1) {
        alias = path.substr(0, position);
        pagePath = path.substr(position + 1, path.length);
    } else {
        alias = path;
    }
    if (pluginInfoMap.hasOwnProperty(alias)) {
        var realPath = '';
        if (pagePath.length === 0) {
            realPath = '__plugin__/' + pluginInfoMap[alias].appid;
            return require(realPath);
        } else {
            realPath = '__plugin__/' + pluginInfoMap[alias].appid + '/' + pagePath;
            return require(realPath);
        }
    } else {
        console.error('not found alias: ', alias);
        throw new Error('Plugin ' + alias + ' is not defined.')
    }
};
define("subpackages/audio/game.js", function(require, module, exports) {
    var e, t;
    System.register("chunks:///_virtual/audio", [], function() {
        return {
            execute: function() {}
        }
    }), e = "virtual:///prerequisite-imports/audio", t = "chunks:///_virtual/audio", System.register(e, [t], function(e, t) {
        return {
            setters: [function(t) {
                var u = {};
                for (var r in t) "default" !== r && "__esModule" !== r && (u[r] = t[r]);
                e(u)
            }],
            execute: function() {}
        }
    });
});
require("subpackages/audio/game.js");