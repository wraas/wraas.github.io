// Rick GIF customizer: decodes rick.gif, overlays a caption, re-encodes it.
// No external dependencies. decode()/encode() are pure so they can be unit-tested in Node.
var GifMaker = (function () {
    "use strict";

    // --- Decoder ---

    function lzwDecode(minCodeSize, data, pixelCount) {
        var clear = 1 << minCodeSize;
        var eoi = clear + 1;
        var out = new Uint8Array(pixelCount);
        var prefix = new Uint16Array(4096);
        var suffix = new Uint8Array(4096);
        var stack = new Uint8Array(4097);
        var size = minCodeSize + 1;
        var next = eoi + 1;
        var prev = -1;
        var first = 0;
        var bits = 0;
        var cnt = 0;
        var pos = 0;
        var o = 0;
        var i;
        for (i = 0; i < clear; i++) suffix[i] = i;

        while (o < pixelCount) {
            while (cnt < size && pos < data.length) {
                bits |= data[pos++] << cnt;
                cnt += 8;
            }
            if (cnt < size) break;
            var code = bits & ((1 << size) - 1);
            bits >>>= size;
            cnt -= size;

            if (code === clear) {
                size = minCodeSize + 1;
                next = eoi + 1;
                prev = -1;
                continue;
            }
            if (code === eoi) break;
            if (prev === -1) {
                out[o++] = suffix[code];
                prev = code;
                first = code;
                continue;
            }
            var cur = code;
            var sp = 0;
            if (code >= next) {
                stack[sp++] = first;
                cur = prev;
            }
            while (cur >= clear) {
                stack[sp++] = suffix[cur];
                cur = prefix[cur];
            }
            first = suffix[cur];
            stack[sp++] = first;
            if (next < 4096) {
                prefix[next] = prev;
                suffix[next] = first;
                next++;
                if (next === (1 << size) && size < 12) size++;
            }
            prev = code;
            while (sp > 0 && o < pixelCount) out[o++] = stack[--sp];
        }
        return out;
    }

    // Returns { width, height, frames: [{ rgba: Uint8ClampedArray, delay: centiseconds }] }.
    // Each frame is the fully composited canvas (disposal methods applied).
    function decode(bytes) {
        var p = 6;
        var width = bytes[p] | (bytes[p + 1] << 8);
        var height = bytes[p + 2] | (bytes[p + 3] << 8);
        var flags = bytes[p + 4];
        p += 7;
        var globalPalette = null;
        if (flags & 0x80) {
            var n = 3 << ((flags & 7) + 1);
            globalPalette = bytes.subarray(p, p + n);
            p += n;
        }

        var canvas = new Uint8ClampedArray(width * height * 4);
        var frames = [];
        var gce = { delay: 10, transparent: -1, disposal: 0 };
        var pending = null; // disposal to apply before the next frame

        function applyDisposal() {
            if (!pending) return;
            if (pending.method === 2) {
                for (var y = pending.y; y < pending.y + pending.h; y++) {
                    for (var x = pending.x; x < pending.x + pending.w; x++) {
                        canvas.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 4);
                    }
                }
            } else if (pending.method === 3 && pending.saved) {
                canvas.set(pending.saved);
            }
            pending = null;
        }

        while (p < bytes.length) {
            var block = bytes[p++];
            if (block === 0x3b) break;
            if (block === 0x21) {
                var label = bytes[p++];
                if (label === 0xf9) {
                    var gflags = bytes[p + 1];
                    gce = {
                        disposal: (gflags >> 2) & 7,
                        delay: bytes[p + 2] | (bytes[p + 3] << 8),
                        transparent: gflags & 1 ? bytes[p + 4] : -1
                    };
                }
                while (bytes[p] !== 0) p += bytes[p] + 1;
                p++;
            } else if (block === 0x2c) {
                var fx = bytes[p] | (bytes[p + 1] << 8);
                var fy = bytes[p + 2] | (bytes[p + 3] << 8);
                var fw = bytes[p + 4] | (bytes[p + 5] << 8);
                var fh = bytes[p + 6] | (bytes[p + 7] << 8);
                var iflags = bytes[p + 8];
                p += 9;
                var palette = globalPalette;
                if (iflags & 0x80) {
                    var ln = 3 << ((iflags & 7) + 1);
                    palette = bytes.subarray(p, p + ln);
                    p += ln;
                }
                var minCode = bytes[p++];
                var chunks = [];
                var total = 0;
                while (bytes[p] !== 0) {
                    chunks.push(bytes.subarray(p + 1, p + 1 + bytes[p]));
                    total += bytes[p];
                    p += bytes[p] + 1;
                }
                p++;
                var data = new Uint8Array(total);
                var off = 0;
                chunks.forEach(function (c) { data.set(c, off); off += c.length; });
                var indices = lzwDecode(minCode, data, fw * fh);

                applyDisposal();
                var saved = gce.disposal === 3 ? new Uint8ClampedArray(canvas) : null;
                var interlaced = !!(iflags & 0x40);
                var rows = [];
                if (interlaced) {
                    [[0, 8], [4, 8], [2, 4], [1, 2]].forEach(function (pass) {
                        for (var r = pass[0]; r < fh; r += pass[1]) rows.push(r);
                    });
                }
                for (var row = 0; row < fh; row++) {
                    var destRow = fy + (interlaced ? rows[row] : row);
                    for (var col = 0; col < fw; col++) {
                        var idx = indices[row * fw + col];
                        if (idx === gce.transparent) continue;
                        var d = (destRow * width + fx + col) * 4;
                        canvas[d] = palette[idx * 3];
                        canvas[d + 1] = palette[idx * 3 + 1];
                        canvas[d + 2] = palette[idx * 3 + 2];
                        canvas[d + 3] = 255;
                    }
                }
                frames.push({ rgba: new Uint8ClampedArray(canvas), delay: gce.delay });
                pending = { method: gce.disposal, x: fx, y: fy, w: fw, h: fh, saved: saved };
                gce = { delay: 10, transparent: -1, disposal: 0 };
            } else {
                break;
            }
        }
        return { width: width, height: height, frames: frames };
    }

    // --- Encoder ---

    // Fixed 3-3-2 palette with 4x4 ordered dithering.
    var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

    function buildPalette() {
        var pal = new Uint8Array(768);
        for (var i = 0; i < 256; i++) {
            pal[i * 3] = Math.round(((i >> 5) & 7) * 255 / 7);
            pal[i * 3 + 1] = Math.round(((i >> 2) & 7) * 255 / 7);
            pal[i * 3 + 2] = Math.round((i & 3) * 255 / 3);
        }
        return pal;
    }

    function quantize(rgba, width, height) {
        var out = new Uint8Array(width * height);
        for (var y = 0; y < height; y++) {
            for (var x = 0; x < width; x++) {
                var s = (y * width + x) * 4;
                var t = BAYER[(y & 3) * 4 + (x & 3)] / 16 - 0.5;
                var r = Math.round(Math.min(255, Math.max(0, rgba[s] + t * 36)) * 7 / 255);
                var g = Math.round(Math.min(255, Math.max(0, rgba[s + 1] + t * 36)) * 7 / 255);
                var b = Math.round(Math.min(255, Math.max(0, rgba[s + 2] + t * 85)) * 3 / 255);
                out[y * width + x] = (r << 5) | (g << 2) | b;
            }
        }
        return out;
    }

    function lzwEncode(indices) {
        var minCode = 8;
        var clear = 256;
        var eoi = 257;
        var out = [];
        var dict = new Map();
        var next = eoi + 1;
        var size = minCode + 1;
        var buf = 0;
        var cnt = 0;

        function emit(code) {
            buf |= code << cnt;
            cnt += size;
            while (cnt >= 8) {
                out.push(buf & 255);
                buf >>>= 8;
                cnt -= 8;
            }
        }

        emit(clear);
        var prefix = indices[0];
        for (var i = 1; i < indices.length; i++) {
            var k = indices[i];
            var key = (prefix << 8) | k;
            var found = dict.get(key);
            if (found !== undefined) {
                prefix = found;
                continue;
            }
            emit(prefix);
            if (next < 4096) {
                dict.set(key, next);
                if (next === (1 << size) && size < 12) size++;
                next++;
            } else {
                emit(clear);
                dict.clear();
                next = eoi + 1;
                size = minCode + 1;
            }
            prefix = k;
        }
        emit(prefix);
        emit(eoi);
        if (cnt > 0) out.push(buf & 255);
        return out;
    }

    // frames: [{ rgba, delay }]. Returns a Uint8Array holding a looping GIF89a.
    function encode(width, height, frames) {
        var out = [];
        function u16(v) { out.push(v & 255, (v >> 8) & 255); }
        function str(s) { for (var i = 0; i < s.length; i++) out.push(s.charCodeAt(i)); }

        str("GIF89a");
        u16(width);
        u16(height);
        out.push(0xf7, 0, 0);
        var pal = buildPalette();
        for (var i = 0; i < pal.length; i++) out.push(pal[i]);
        out.push(0x21, 0xff, 11);
        str("NETSCAPE2.0");
        out.push(3, 1, 0, 0, 0);

        frames.forEach(function (f) {
            out.push(0x21, 0xf9, 4, 0);
            u16(Math.max(2, f.delay));
            out.push(0, 0);
            out.push(0x2c);
            u16(0);
            u16(0);
            u16(width);
            u16(height);
            out.push(0, 8);
            var data = lzwEncode(quantize(f.rgba, width, height));
            for (var p = 0; p < data.length; p += 255) {
                var n = Math.min(255, data.length - p);
                out.push(n);
                for (var j = 0; j < n; j++) out.push(data[p + j]);
            }
            out.push(0);
        });
        out.push(0x3b);
        return new Uint8Array(out);
    }

    // --- Caption overlay (browser only) ---

    function wrapLines(ctx, text, maxWidth) {
        var words = text.split(/\s+/).filter(Boolean);
        var lines = [];
        var line = "";
        words.forEach(function (w) {
            var test = line ? line + " " + w : w;
            if (line && ctx.measureText(test).width > maxWidth) {
                lines.push(line);
                line = w;
            } else {
                line = test;
            }
        });
        if (line) lines.push(line);
        return lines;
    }

    // Draws the caption on every frame and returns the new frame list.
    function captionFrames(decoded, caption, position) {
        var w = decoded.width;
        var h = decoded.height;
        var base = document.createElement("canvas");
        base.width = w;
        base.height = h;
        var bctx = base.getContext("2d");
        var canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext("2d", { willReadFrequently: true });

        var text = caption.toUpperCase();
        var fontSize = Math.round(h / 8);
        var lines;
        do {
            ctx.font = "bold " + fontSize + "px Impact, 'Arial Black', sans-serif";
            lines = wrapLines(ctx, text, w - 20);
            fontSize -= 2;
        } while (lines.length * fontSize * 1.1 > h / 2 && fontSize > 10);
        var lineHeight = fontSize * 1.15;

        return decoded.frames.map(function (f) {
            bctx.putImageData(new ImageData(f.rgba, w, h), 0, 0);
            ctx.fillStyle = "#000";
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(base, 0, 0);
            if (lines.length) {
                ctx.font = "bold " + fontSize + "px Impact, 'Arial Black', sans-serif";
                ctx.textAlign = "center";
                ctx.textBaseline = "top";
                ctx.lineJoin = "round";
                ctx.lineWidth = Math.max(3, fontSize / 6);
                ctx.strokeStyle = "#000";
                ctx.fillStyle = "#fff";
                var startY = position === "top" ? 8 : h - 8 - lines.length * lineHeight;
                lines.forEach(function (line, i) {
                    ctx.strokeText(line, w / 2, startY + i * lineHeight);
                    ctx.fillText(line, w / 2, startY + i * lineHeight);
                });
            }
            return { rgba: ctx.getImageData(0, 0, w, h).data, delay: f.delay };
        });
    }

    var cache = null;

    function make(caption, position) {
        var source = cache ? Promise.resolve(cache) : fetch("/rick.gif")
            .then(function (r) {
                if (!r.ok) throw new Error("rick.gif not found");
                return r.arrayBuffer();
            })
            .then(function (buf) {
                cache = decode(new Uint8Array(buf));
                return cache;
            });
        // Let the UI paint the "working" state before the CPU-heavy encode.
        return source.then(function (decoded) {
            return new Promise(function (resolve) { setTimeout(resolve, 20); }).then(function () {
                var frames = captionFrames(decoded, caption, position);
                return encode(decoded.width, decoded.height, frames);
            });
        });
    }

    function toDataUrl(bytes) {
        return new Promise(function (resolve, reject) {
            var reader = new FileReader();
            reader.onload = function () { resolve(reader.result); };
            reader.onerror = reject;
            reader.readAsDataURL(new Blob([bytes], { type: "image/gif" }));
        });
    }

    return { decode: decode, encode: encode, make: make, toDataUrl: toDataUrl };
})();

if (typeof module !== "undefined" && module.exports) module.exports = GifMaker;
