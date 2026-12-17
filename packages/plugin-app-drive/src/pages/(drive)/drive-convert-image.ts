/**
 * Raster formats the canvas cannot encode/decode itself, implemented from
 * their specifications: BMP, ICO (PNG-in-ICO), GIF (median-cut palette +
 * LZW), Netpbm (PPM/PGM/PBM), TGA and baseline TIFF decoding. Everything
 * works on plain RGBA buffers so it is testable outside the browser.
 */

import { decompressBytes } from "./drive-convert-archive";

export type RgbaImage = {
	width: number;
	height: number;
	/** RGBA, row-major, top row first. */
	data: Uint8ClampedArray<ArrayBuffer>;
};

export const MAX_IMAGE_PIXELS = 64 * 1024 * 1024;

function assertImageSize(width: number, height: number): void {
	if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error("Image has invalid dimensions");
	if (width * height > MAX_IMAGE_PIXELS) throw new Error("Image is too large to convert in the browser (limit 64 megapixels)");
}

function makeImage(width: number, height: number): RgbaImage {
	assertImageSize(width, height);
	return { width, height, data: new Uint8ClampedArray(width * height * 4) };
}

/** Composites a pixel over white for formats without alpha. */
function overWhite(data: Uint8ClampedArray, offset: number): [number, number, number] {
	const alpha = data[offset + 3]! / 255;
	return [
		Math.round(data[offset]! * alpha + 255 * (1 - alpha)),
		Math.round(data[offset + 1]! * alpha + 255 * (1 - alpha)),
		Math.round(data[offset + 2]! * alpha + 255 * (1 - alpha)),
	];
}

/* ------------------------------------------------------------------- bmp -- */

/** 32-bit BGRA BMP (BITMAPINFOHEADER, bottom-up); alpha is preserved. */
export function encodeBmp(image: RgbaImage): Uint8Array {
	assertImageSize(image.width, image.height);
	const rowBytes = image.width * 4;
	const out = new Uint8Array(54 + rowBytes * image.height);
	const view = new DataView(out.buffer);
	out[0] = 0x42; out[1] = 0x4d; // "BM"
	view.setUint32(2, out.length, true);
	view.setUint32(10, 54, true);
	view.setUint32(14, 40, true);
	view.setInt32(18, image.width, true);
	view.setInt32(22, image.height, true); // positive = bottom-up
	view.setUint16(26, 1, true);
	view.setUint16(28, 32, true);
	view.setUint32(34, rowBytes * image.height, true);
	view.setInt32(38, 2835, true); // 72 DPI in px/m
	view.setInt32(42, 2835, true);
	for (let y = 0; y < image.height; y += 1) {
		const srcRow = (image.height - 1 - y) * image.width * 4;
		let dst = 54 + y * rowBytes;
		for (let x = 0; x < image.width; x += 1) {
			const src = srcRow + x * 4;
			out[dst] = image.data[src + 2]!;
			out[dst + 1] = image.data[src + 1]!;
			out[dst + 2] = image.data[src]!;
			out[dst + 3] = image.data[src + 3]!;
			dst += 4;
		}
	}
	return out;
}

/** Decodes uncompressed 24/32-bit BMP (also used as a canvas fallback). */
export function decodeBmp(bytes: Uint8Array): RgbaImage {
	if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) throw new Error("Not a BMP file");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const dataOffset = view.getUint32(10, true);
	const headerSize = view.getUint32(14, true);
	if (headerSize < 40) throw new Error("Unsupported BMP variant (pre-Windows header)");
	const width = view.getInt32(18, true);
	const rawHeight = view.getInt32(22, true);
	const bpp = view.getUint16(28, true);
	const compression = view.getUint32(30, true);
	if (compression !== 0) throw new Error("Compressed BMP files are not supported");
	if (bpp !== 24 && bpp !== 32) throw new Error(`Unsupported BMP colour depth (${bpp} bpp, only 24/32)`);
	const height = Math.abs(rawHeight);
	const topDown = rawHeight < 0;
	const image = makeImage(width, height);
	const rowBytes = Math.floor((width * bpp + 31) / 32) * 4;
	for (let y = 0; y < height; y += 1) {
		const srcRow = dataOffset + (topDown ? y : height - 1 - y) * rowBytes;
		for (let x = 0; x < width; x += 1) {
			const src = srcRow + x * (bpp / 8);
			if (src + bpp / 8 > bytes.length) throw new Error("Corrupt BMP file (pixel data overruns the file)");
			const dst = (y * width + x) * 4;
			image.data[dst] = bytes[src + 2]!;
			image.data[dst + 1] = bytes[src + 1]!;
			image.data[dst + 2] = bytes[src]!;
			image.data[dst + 3] = bpp === 32 ? bytes[src + 3]! : 255;
		}
	}
	return image;
}

/* ------------------------------------------------------------------- ico -- */

/** ICO wrapping a PNG payload (the Vista+ form); both dimensions must fit in 256 px. */
export function encodeIco(png: Uint8Array, width: number, height: number): Uint8Array {
	if (width < 1 || height < 1 || width > 256 || height > 256) throw new Error("ICO images must be at most 256×256 px");
	if (png.length < 8 || png[0] !== 0x89 || png[1] !== 0x50) throw new Error("ICO payload must be a PNG image");
	const out = new Uint8Array(6 + 16 + png.length);
	const view = new DataView(out.buffer);
	view.setUint16(2, 1, true); // type: icon
	view.setUint16(4, 1, true); // one image
	out[6] = width === 256 ? 0 : width;
	out[7] = height === 256 ? 0 : height;
	view.setUint16(10, 1, true); // colour planes
	view.setUint16(12, 32, true); // bits per pixel
	view.setUint32(14, png.length, true);
	view.setUint32(18, 22, true); // payload offset
	out.set(png, 22);
	return out;
}

/* ------------------------------------------------------------------- gif -- */

type Rgb = [number, number, number];

/** Median-cut palette of at most `maxColors` colours from sampled pixels. */
function medianCutPalette(samples: Rgb[], maxColors: number): Rgb[] {
	if (samples.length === 0) return [[0, 0, 0]];
	type Box = { pixels: Rgb[]; range: number; channel: number };
	const measure = (pixels: Rgb[]): Box => {
		let range = 0;
		let channel = 0;
		for (let c = 0; c < 3; c += 1) {
			let min = 255;
			let max = 0;
			for (const pixel of pixels) { min = Math.min(min, pixel[c]!); max = Math.max(max, pixel[c]!); }
			if (max - min > range) { range = max - min; channel = c; }
		}
		return { pixels, range, channel };
	};
	const boxes: Box[] = [measure(samples)];
	while (boxes.length < maxColors) {
		boxes.sort((a, b) => b.range * Math.sqrt(b.pixels.length) - a.range * Math.sqrt(a.pixels.length));
		const box = boxes[0]!;
		if (box.range === 0 || box.pixels.length < 2) break;
		const sorted = [...box.pixels].sort((a, b) => a[box.channel]! - b[box.channel]!);
		const mid = Math.floor(sorted.length / 2);
		boxes.splice(0, 1, measure(sorted.slice(0, mid)), measure(sorted.slice(mid)));
	}
	return boxes.map((box) => {
		const sum = [0, 0, 0];
		for (const pixel of box.pixels) { sum[0] += pixel[0]; sum[1] += pixel[1]; sum[2] += pixel[2]; }
		return [Math.round(sum[0] / box.pixels.length), Math.round(sum[1] / box.pixels.length), Math.round(sum[2] / box.pixels.length)] as Rgb;
	});
}

/** GIF LZW compressor over palette indices (minimum code size 8). */
function gifLzw(indices: Uint8Array): Uint8Array {
	const CLEAR = 256;
	const EOI = 257;
	const out: number[] = [];
	let bitBuffer = 0;
	let bitCount = 0;
	let codeSize = 9;
	const emit = (code: number) => {
		bitBuffer |= code << bitCount;
		bitCount += codeSize;
		while (bitCount >= 8) { out.push(bitBuffer & 0xff); bitBuffer >>= 8; bitCount -= 8; }
	};
	let dictionary = new Map<number, number>();
	let nextCode = EOI + 1;
	emit(CLEAR);
	let prefix = indices[0] ?? 0;
	for (let i = 1; i < indices.length; i += 1) {
		const pixel = indices[i]!;
		const key = (prefix << 8) | pixel;
		const known = dictionary.get(key);
		if (known !== undefined) { prefix = known; continue; }
		emit(prefix);
		if (nextCode < 4096) {
			dictionary.set(key, nextCode);
			nextCode += 1;
			// The decoder adds its entry one code later than we do, so the
			// code size grows when our next code passes the current limit.
			if (nextCode > (1 << codeSize) && codeSize < 12) codeSize += 1;
		} else {
			emit(CLEAR);
			dictionary = new Map();
			nextCode = EOI + 1;
			codeSize = 9;
		}
		prefix = pixel;
	}
	emit(prefix);
	emit(EOI);
	if (bitCount > 0) out.push(bitBuffer & 0xff);
	return new Uint8Array(out);
}

/**
 * Static GIF89a. Colours are reduced to a 256-colour median-cut palette;
 * pixels below 50% opacity become the transparent index. Animated sources
 * keep only the frame the browser decoded (first frame).
 */
export function encodeGif(image: RgbaImage): Uint8Array {
	assertImageSize(image.width, image.height);
	const pixelCount = image.width * image.height;
	let hasTransparency = false;
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i]! < 128) { hasTransparency = true; break; }
	const maxColors = hasTransparency ? 255 : 256;
	const stride = Math.max(1, Math.floor(pixelCount / 65536));
	const samples: Rgb[] = [];
	for (let p = 0; p < pixelCount; p += stride) {
		const offset = p * 4;
		if (image.data[offset + 3]! < 128) continue;
		samples.push([image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!]);
	}
	const palette = medianCutPalette(samples, maxColors);
	const transparentIndex = hasTransparency ? palette.length : -1;
	const cache = new Map<number, number>();
	const nearest = (r: number, g: number, b: number): number => {
		// 5 bits per channel keeps the cache bounded on photo-sized inputs;
		// the palette step is far coarser than that quantisation.
		const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
		const hit = cache.get(key);
		if (hit !== undefined) return hit;
		let best = 0;
		let bestDistance = Infinity;
		for (let i = 0; i < palette.length; i += 1) {
			const [pr, pg, pb] = palette[i]!;
			const distance = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
			if (distance < bestDistance) { bestDistance = distance; best = i; if (distance === 0) break; }
		}
		cache.set(key, best);
		return best;
	};
	const indices = new Uint8Array(pixelCount);
	for (let p = 0; p < pixelCount; p += 1) {
		const offset = p * 4;
		indices[p] = image.data[offset + 3]! < 128 ? transparentIndex : nearest(image.data[offset]!, image.data[offset + 1]!, image.data[offset + 2]!);
	}
	const compressed = gifLzw(indices);
	const header = new Uint8Array(13 + 256 * 3);
	const view = new DataView(header.buffer);
	header.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]); // GIF89a
	view.setUint16(6, image.width, true);
	view.setUint16(8, image.height, true);
	header[10] = 0xf7; // global colour table, 8-bit colour resolution, 256 entries
	header[11] = 0; // background
	header[12] = 0; // aspect
	for (let i = 0; i < palette.length; i += 1) header.set(palette[i]!, 13 + i * 3);
	const descriptor = new Uint8Array(10);
	const descriptorView = new DataView(descriptor.buffer);
	descriptor[0] = 0x2c; // image separator
	descriptorView.setUint16(5, image.width, true);
	descriptorView.setUint16(7, image.height, true);
	const parts: Uint8Array[] = [header];
	if (hasTransparency) {
		parts.push(new Uint8Array([0x21, 0xf9, 4, 0x01, 0, 0, transparentIndex, 0]));
	}
	parts.push(descriptor, new Uint8Array([8])); // LZW minimum code size
	for (let offset = 0; offset < compressed.length; offset += 255) {
		const block = compressed.subarray(offset, Math.min(compressed.length, offset + 255));
		parts.push(new Uint8Array([block.length]), block);
	}
	parts.push(new Uint8Array([0, 0x3b])); // block terminator + trailer
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let cursor = 0;
	for (const part of parts) { out.set(part, cursor); cursor += part.length; }
	return out;
}

/* ---------------------------------------------------------------- netpbm -- */

export function encodePpm(image: RgbaImage): Uint8Array {
	const head = new TextEncoder().encode(`P6\n${image.width} ${image.height}\n255\n`);
	const out = new Uint8Array(head.length + image.width * image.height * 3);
	out.set(head);
	let dst = head.length;
	for (let offset = 0; offset < image.data.length; offset += 4) {
		const [r, g, b] = overWhite(image.data, offset);
		out[dst] = r; out[dst + 1] = g; out[dst + 2] = b;
		dst += 3;
	}
	return out;
}

export function encodePgm(image: RgbaImage): Uint8Array {
	const head = new TextEncoder().encode(`P5\n${image.width} ${image.height}\n255\n`);
	const out = new Uint8Array(head.length + image.width * image.height);
	out.set(head);
	let dst = head.length;
	for (let offset = 0; offset < image.data.length; offset += 4) {
		const [r, g, b] = overWhite(image.data, offset);
		out[dst] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
		dst += 1;
	}
	return out;
}

/** Binary PBM (P4): 1 = black, rows packed MSB-first. Threshold at 50% grey. */
export function encodePbm(image: RgbaImage): Uint8Array {
	const head = new TextEncoder().encode(`P4\n${image.width} ${image.height}\n`);
	const rowBytes = Math.ceil(image.width / 8);
	const out = new Uint8Array(head.length + rowBytes * image.height);
	out.set(head);
	for (let y = 0; y < image.height; y += 1) {
		for (let x = 0; x < image.width; x += 1) {
			const [r, g, b] = overWhite(image.data, (y * image.width + x) * 4);
			if (0.299 * r + 0.587 * g + 0.114 * b < 128) {
				out[head.length + y * rowBytes + (x >> 3)]! |= 0x80 >> (x & 7);
			}
		}
	}
	return out;
}

/** Decodes P1–P6 (ASCII and binary Netpbm), scaling maxval to 8 bits. */
export function decodeNetpbm(bytes: Uint8Array): RgbaImage {
	const text = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 4096)));
	const magic = /^P([1-6])\s/.exec(text);
	if (!magic) throw new Error("Not a Netpbm (PPM/PGM/PBM) file");
	const kind = Number(magic[1]);
	// Tokenize the header, honouring `#` comments.
	let cursor = 2;
	const nextToken = (): string => {
		for (;;) {
			while (cursor < bytes.length && bytes[cursor]! <= 0x20) cursor += 1;
			if (bytes[cursor] === 0x23) { while (cursor < bytes.length && bytes[cursor] !== 0x0a) cursor += 1; continue; }
			break;
		}
		const start = cursor;
		while (cursor < bytes.length && bytes[cursor]! > 0x20 && bytes[cursor] !== 0x23) cursor += 1;
		return new TextDecoder("latin1").decode(bytes.subarray(start, cursor));
	};
	const width = Number(nextToken());
	const height = Number(nextToken());
	const bitmap = kind === 1 || kind === 4;
	const maxval = bitmap ? 1 : Number(nextToken());
	if (!maxval || maxval > 65535) throw new Error("Corrupt Netpbm file (bad maxval)");
	const image = makeImage(width, height);
	const scale = (value: number) => Math.round((value / maxval) * 255);
	const setGrey = (pixel: number, value: number) => {
		const dst = pixel * 4;
		image.data[dst] = value; image.data[dst + 1] = value; image.data[dst + 2] = value; image.data[dst + 3] = 255;
	};
	if (kind <= 3) {
		// ASCII payload: whitespace-separated samples.
		const rest = new TextDecoder("latin1").decode(bytes.subarray(cursor));
		const values = rest.split(/\s+/).filter(Boolean).map(Number);
		const channels = kind === 3 ? 3 : 1;
		if (values.length < width * height * channels) throw new Error("Corrupt Netpbm file (truncated pixel data)");
		for (let p = 0; p < width * height; p += 1) {
			if (kind === 1) setGrey(p, values[p] ? 0 : 255);
			else if (kind === 2) setGrey(p, scale(values[p]!));
			else {
				const dst = p * 4;
				image.data[dst] = scale(values[p * 3]!);
				image.data[dst + 1] = scale(values[p * 3 + 1]!);
				image.data[dst + 2] = scale(values[p * 3 + 2]!);
				image.data[dst + 3] = 255;
			}
		}
		return image;
	}
	cursor += 1; // exactly one whitespace byte separates header and binary payload
	if (kind === 4) {
		const rowBytes = Math.ceil(width / 8);
		if (cursor + rowBytes * height > bytes.length) throw new Error("Corrupt PBM file (truncated pixel data)");
		for (let y = 0; y < height; y += 1) {
			for (let x = 0; x < width; x += 1) {
				const bit = (bytes[cursor + y * rowBytes + (x >> 3)]! >> (7 - (x & 7))) & 1;
				setGrey(y * width + x, bit ? 0 : 255);
			}
		}
		return image;
	}
	const channels = kind === 6 ? 3 : 1;
	const bytesPerSample = maxval > 255 ? 2 : 1;
	if (cursor + width * height * channels * bytesPerSample > bytes.length) throw new Error("Corrupt Netpbm file (truncated pixel data)");
	const sample = (index: number) => bytesPerSample === 2
		? (bytes[cursor + index * 2]! << 8) | bytes[cursor + index * 2 + 1]!
		: bytes[cursor + index]!;
	for (let p = 0; p < width * height; p += 1) {
		if (channels === 1) setGrey(p, scale(sample(p)));
		else {
			const dst = p * 4;
			image.data[dst] = scale(sample(p * 3));
			image.data[dst + 1] = scale(sample(p * 3 + 1));
			image.data[dst + 2] = scale(sample(p * 3 + 2));
			image.data[dst + 3] = 255;
		}
	}
	return image;
}

/* ------------------------------------------------------------------- tga -- */

/** Uncompressed truecolour TGA (type 2), 32 bpp when alpha is used, else 24. */
export function encodeTga(image: RgbaImage): Uint8Array {
	assertImageSize(image.width, image.height);
	let hasAlpha = false;
	for (let i = 3; i < image.data.length; i += 4) if (image.data[i]! !== 255) { hasAlpha = true; break; }
	const bpp = hasAlpha ? 32 : 24;
	const out = new Uint8Array(18 + image.width * image.height * (bpp / 8));
	const view = new DataView(out.buffer);
	out[2] = 2; // truecolour
	view.setUint16(12, image.width, true);
	view.setUint16(14, image.height, true);
	out[16] = bpp;
	out[17] = 0x20 | (hasAlpha ? 8 : 0); // top-left origin + alpha bits
	let dst = 18;
	for (let offset = 0; offset < image.data.length; offset += 4) {
		out[dst] = image.data[offset + 2]!;
		out[dst + 1] = image.data[offset + 1]!;
		out[dst + 2] = image.data[offset]!;
		dst += 3;
		if (hasAlpha) { out[dst] = image.data[offset + 3]!; dst += 1; }
	}
	return out;
}

/** Decodes TGA types 1/2/3 and RLE 9/10/11 at 8/16/24/32 bpp, with colour maps. */
export function decodeTga(bytes: Uint8Array): RgbaImage {
	if (bytes.length < 18) throw new Error("Not a TGA file");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const idLength = bytes[0]!;
	const colorMapType = bytes[1]!;
	const imageType = bytes[2]!;
	const mapStart = view.getUint16(3, true);
	const mapLength = view.getUint16(5, true);
	const mapDepth = bytes[7]!;
	const width = view.getUint16(12, true);
	const height = view.getUint16(14, true);
	const bpp = bytes[16]!;
	const descriptor = bytes[17]!;
	if (![1, 2, 3, 9, 10, 11].includes(imageType)) throw new Error(`Unsupported TGA image type (${imageType})`);
	const image = makeImage(width, height);
	let cursor = 18 + idLength;
	const readPixel = (at: number, depth: number): [number, number, number, number] => {
		if (depth === 8) { const v = bytes[at]!; return [v, v, v, 255]; }
		if (depth === 16) {
			const value = bytes[at]! | (bytes[at + 1]! << 8);
			const expand = (bits: number) => (bits << 3) | (bits >> 2);
			return [expand((value >> 10) & 31), expand((value >> 5) & 31), expand(value & 31), value & 0x8000 ? 255 : 0];
		}
		if (depth === 24) return [bytes[at + 2]!, bytes[at + 1]!, bytes[at]!, 255];
		if (depth === 32) return [bytes[at + 2]!, bytes[at + 1]!, bytes[at]!, bytes[at + 3]!];
		throw new Error(`Unsupported TGA colour depth (${depth} bpp)`);
	};
	const palette: [number, number, number, number][] = [];
	if (colorMapType === 1) {
		const entryBytes = Math.ceil(mapDepth / 8);
		for (let i = 0; i < mapLength; i += 1) palette[mapStart + i] = readPixel(cursor + i * entryBytes, mapDepth);
		cursor += mapLength * entryBytes;
	}
	const pixelBytes = Math.ceil(bpp / 8);
	const total = width * height;
	const pixels: [number, number, number, number][] = Array.from({ length: total });
	const decodeOne = (at: number): [number, number, number, number] => {
		if (imageType === 1 || imageType === 9) {
			const index = bpp === 8 ? bytes[at]! : bytes[at]! | (bytes[at + 1]! << 8);
			const colour = palette[index];
			if (!colour) throw new Error("Corrupt TGA file (palette index out of range)");
			return colour;
		}
		return readPixel(at, bpp);
	};
	if (imageType >= 9) {
		let filled = 0;
		while (filled < total) {
			if (cursor >= bytes.length) throw new Error("Corrupt TGA file (truncated RLE data)");
			const packet = bytes[cursor]!;
			cursor += 1;
			const count = (packet & 0x7f) + 1;
			if (packet & 0x80) {
				const colour = decodeOne(cursor);
				cursor += pixelBytes;
				for (let i = 0; i < count && filled < total; i += 1) pixels[filled++] = colour;
			} else {
				for (let i = 0; i < count && filled < total; i += 1) { pixels[filled++] = decodeOne(cursor); cursor += pixelBytes; }
			}
		}
	} else {
		if (cursor + total * pixelBytes > bytes.length) throw new Error("Corrupt TGA file (truncated pixel data)");
		for (let i = 0; i < total; i += 1) pixels[i] = decodeOne(cursor + i * pixelBytes);
	}
	const flipY = !(descriptor & 0x20);
	const flipX = Boolean(descriptor & 0x10);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const src = pixels[(flipY ? height - 1 - y : y) * width + (flipX ? width - 1 - x : x)]!;
			const dst = (y * width + x) * 4;
			image.data[dst] = src[0];
			image.data[dst + 1] = src[1];
			image.data[dst + 2] = src[2];
			image.data[dst + 3] = src[3];
		}
	}
	return image;
}

/* ------------------------------------------------------------------ tiff -- */

function decodePackBits(bytes: Uint8Array, expected: number): Uint8Array {
	const out = new Uint8Array(expected);
	let src = 0;
	let dst = 0;
	while (src < bytes.length && dst < expected) {
		const header = bytes[src++]!;
		if (header <= 127) {
			const count = header + 1;
			out.set(bytes.subarray(src, src + count), dst);
			src += count;
			dst += count;
		} else if (header >= 129) {
			const count = 257 - header;
			out.fill(bytes[src++]!, dst, dst + count);
			dst += count;
		}
	}
	if (dst !== expected) throw new Error("Corrupt TIFF file (PackBits strip size mismatch)");
	return out;
}

/** TIFF-flavoured LZW: MSB-first codes, early change, clear=256, EOI=257. */
function decodeTiffLzw(bytes: Uint8Array, expected: number): Uint8Array {
	const out = new Uint8Array(expected);
	let dst = 0;
	let bitPos = 0;
	let codeSize = 9;
	let table: Uint8Array[] = [];
	const reset = () => {
		table = Array.from({ length: 256 }, (_, i) => new Uint8Array([i]));
		table.push(new Uint8Array(0), new Uint8Array(0)); // clear + EOI slots
		codeSize = 9;
	};
	reset();
	let previous: Uint8Array | null = null;
	const readCode = (): number => {
		if (bitPos + codeSize > bytes.length * 8) return -1;
		let value = 0;
		for (let i = 0; i < codeSize; i += 1) {
			const bit = (bytes[(bitPos + i) >> 3]! >> (7 - ((bitPos + i) & 7))) & 1;
			value = (value << 1) | bit;
		}
		bitPos += codeSize;
		return value;
	};
	for (;;) {
		const code = readCode();
		if (code === -1 || code === 257) break;
		if (code === 256) { reset(); previous = null; continue; }
		let entry: Uint8Array;
		if (table[code]) entry = table[code]!;
		else if (previous) { entry = new Uint8Array(previous.length + 1); entry.set(previous); entry[previous.length] = previous[0]!; }
		else throw new Error("Corrupt TIFF file (bad LZW code)");
		if (dst + entry.length > expected) throw new Error("Corrupt TIFF file (LZW strip size mismatch)");
		out.set(entry, dst);
		dst += entry.length;
		if (previous) {
			const added = new Uint8Array(previous.length + 1);
			added.set(previous);
			added[previous.length] = entry[0]!;
			table.push(added);
			// Early change: widen one entry before the table is full.
			if (table.length + 1 >= (1 << codeSize) && codeSize < 12) codeSize += 1;
		}
		previous = entry;
		if (dst >= expected) break;
	}
	if (dst !== expected) throw new Error("Corrupt TIFF file (LZW strip size mismatch)");
	return out;
}

/**
 * Baseline TIFF decoder: first image, strips (no tiles), compression
 * none/PackBits/LZW/deflate, grey/palette/RGB at 1–16 bits per sample.
 * JPEG-compressed and CMYK TIFFs are refused with a clear message.
 */
export async function decodeTiff(bytes: Uint8Array): Promise<RgbaImage> {
	if (bytes.length < 8) throw new Error("Not a TIFF file");
	const little = bytes[0] === 0x49 && bytes[1] === 0x49;
	const big = bytes[0] === 0x4d && bytes[1] === 0x4d;
	if (!little && !big) throw new Error("Not a TIFF file");
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint16(2, little) !== 42) throw new Error("BigTIFF files are not supported");
	const ifdOffset = view.getUint32(4, little);
	if (ifdOffset + 2 > bytes.length) throw new Error("Corrupt TIFF file");
	const entryCount = view.getUint16(ifdOffset, little);
	const typeSizes: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };
	const tags = new Map<number, number[]>();
	for (let i = 0; i < entryCount; i += 1) {
		const at = ifdOffset + 2 + i * 12;
		if (at + 12 > bytes.length) throw new Error("Corrupt TIFF file");
		const tag = view.getUint16(at, little);
		const type = view.getUint16(at + 2, little);
		const count = view.getUint32(at + 4, little);
		const unit = typeSizes[type] ?? 1;
		const valueOffset = count * unit <= 4 ? at + 8 : view.getUint32(at + 8, little);
		const values: number[] = [];
		for (let v = 0; v < Math.min(count, 1_000_000); v += 1) {
			const pos = valueOffset + v * unit;
			if (pos + unit > bytes.length) break;
			if (type === 3 || type === 8) values.push(view.getUint16(pos, little));
			else if (type === 4 || type === 9) values.push(view.getUint32(pos, little));
			else values.push(bytes[pos]!);
		}
		tags.set(tag, values);
	}
	const tag = (id: number, fallback = 0) => tags.get(id)?.[0] ?? fallback;
	const width = tag(256);
	const height = tag(257);
	const bitsPerSample = tags.get(258) ?? [1];
	const compression = tag(259, 1);
	const photometric = tag(262);
	const stripOffsets = tags.get(273) ?? [];
	const samplesPerPixel = tag(277, 1);
	const rowsPerStrip = tag(278, height) || height;
	const stripByteCounts = tags.get(279) ?? [];
	const planar = tag(284, 1);
	const predictor = tag(317, 1);
	if (tags.has(322) || tags.has(323)) throw new Error("Tiled TIFF files are not supported");
	if (photometric === 5) throw new Error("CMYK TIFF files are not supported");
	if (![0, 1, 2, 3].includes(photometric)) throw new Error(`Unsupported TIFF photometric type (${photometric})`);
	if (![1, 5, 8, 32946, 32773].includes(compression)) {
		throw new Error(compression === 6 || compression === 7
			? "JPEG-compressed TIFF files are not supported"
			: `Unsupported TIFF compression (${compression})`);
	}
	const image = makeImage(width, height);
	const bits = bitsPerSample[0]!;
	if (![1, 2, 4, 8, 16].includes(bits)) throw new Error(`Unsupported TIFF bit depth (${bits} bits per sample)`);
	const colorMap = tags.get(320);
	const planes = planar === 2 ? samplesPerPixel : 1;
	const stripsPerPlane = Math.ceil(height / rowsPerStrip);
	// Sample buffer per plane (planar) or one interleaved buffer (chunky).
	const samples: Uint16Array[] = Array.from({ length: planes }, () => new Uint16Array(width * height * (planar === 2 ? 1 : samplesPerPixel)));
	for (let plane = 0; plane < planes; plane += 1) {
		for (let strip = 0; strip < stripsPerPlane; strip += 1) {
			const index = plane * stripsPerPlane + strip;
			const offset = stripOffsets[index];
			const byteCount = stripByteCounts[index];
			if (offset === undefined || byteCount === undefined || offset + byteCount > bytes.length) throw new Error("Corrupt TIFF file (strip overruns the file)");
			const rows = Math.min(rowsPerStrip, height - strip * rowsPerStrip);
			const samplesPerRow = width * (planar === 2 ? 1 : samplesPerPixel);
			const samplesInStrip = samplesPerRow * rows;
			// Sub-byte samples pad each row to a whole byte.
			const expectedBytes = Math.ceil((samplesPerRow * bits) / 8) * rows;
			const raw = bytes.subarray(offset, offset + byteCount);
			let decoded: Uint8Array;
			if (compression === 1) decoded = raw;
			else if (compression === 32773) decoded = decodePackBits(raw, expectedBytes);
			else if (compression === 5) decoded = decodeTiffLzw(raw, expectedBytes);
			else {
				decoded = await decompressBytes(raw, "deflate", expectedBytes);
			}
			if (decoded.length < expectedBytes) throw new Error("Corrupt TIFF file (strip too short)");
			const target = samples[plane]!;
			const base = strip * rowsPerStrip * width * (planar === 2 ? 1 : samplesPerPixel);
			if (bits === 8) {
				for (let i = 0; i < samplesInStrip; i += 1) target[base + i] = decoded[i]!;
			} else if (bits === 16) {
				for (let i = 0; i < samplesInStrip; i += 1) {
					target[base + i] = little ? decoded[i * 2]! | (decoded[i * 2 + 1]! << 8) : (decoded[i * 2]! << 8) | decoded[i * 2 + 1]!;
				}
			} else {
				const perByte = 8 / bits;
				const mask = (1 << bits) - 1;
				const rowBytes = Math.ceil((samplesPerRow * bits) / 8);
				for (let row = 0; row < rows; row += 1) {
					for (let i = 0; i < samplesPerRow; i += 1) {
						const byte = decoded[row * rowBytes + Math.floor(i / perByte)]!;
						target[base + row * samplesPerRow + i] = (byte >> (8 - bits * ((i % perByte) + 1))) & mask;
					}
				}
			}
			if (predictor === 2 && bits >= 8) {
				const strideSamples = planar === 2 ? 1 : samplesPerPixel;
				for (let row = 0; row < rows; row += 1) {
					const rowBase = base + row * width * strideSamples;
					for (let i = strideSamples; i < width * strideSamples; i += 1) {
						target[rowBase + i] = (target[rowBase + i]! + target[rowBase + i - strideSamples]!) & (bits === 16 ? 0xffff : 0xff);
					}
				}
			}
		}
	}
	const maxSample = (1 << bits) - 1;
	const to8 = (value: number) => Math.round((value / maxSample) * 255);
	const sampleAt = (pixel: number, channel: number): number => planar === 2
		? samples[channel]?.[pixel] ?? 0
		: samples[0]![pixel * samplesPerPixel + channel] ?? 0;
	for (let p = 0; p < width * height; p += 1) {
		const dst = p * 4;
		if (photometric === 3) {
			const index = sampleAt(p, 0);
			const entries = colorMap ? colorMap.length / 3 : 0;
			if (!colorMap || index >= entries) throw new Error("Corrupt TIFF file (palette index out of range)");
			image.data[dst] = colorMap[index]! >> 8;
			image.data[dst + 1] = colorMap[entries + index]! >> 8;
			image.data[dst + 2] = colorMap[entries * 2 + index]! >> 8;
			image.data[dst + 3] = samplesPerPixel > 1 ? to8(sampleAt(p, 1)) : 255;
		} else if (photometric === 2) {
			image.data[dst] = to8(sampleAt(p, 0));
			image.data[dst + 1] = to8(sampleAt(p, 1));
			image.data[dst + 2] = to8(sampleAt(p, 2));
			image.data[dst + 3] = samplesPerPixel > 3 ? to8(sampleAt(p, 3)) : 255;
		} else {
			let grey = to8(sampleAt(p, 0));
			if (photometric === 0) grey = 255 - grey; // WhiteIsZero
			image.data[dst] = grey;
			image.data[dst + 1] = grey;
			image.data[dst + 2] = grey;
			image.data[dst + 3] = samplesPerPixel > 1 ? to8(sampleAt(p, 1)) : 255;
		}
	}
	return image;
}
