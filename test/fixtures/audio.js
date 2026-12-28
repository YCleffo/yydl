"use strict";

// MPEG-1 Layer III, 128 kbit/s at 44.1 kHz, no padding. Zeroed side info encodes silence.
const mp3Frame = Buffer.alloc(417);
mp3Frame.set([0xff, 0xfb, 0x90, 0x64]);
const id3 = Buffer.from("4944330300000000000100", "hex");
const id3v4 = Buffer.from("49443304001000000008000000000000000033444904001000000008", "hex");
// Short, silent stereo frames from FFmpeg's anullsrc.
const adts = Buffer.from("fff1508001bffc21100000001c", "hex");
const flacHeader = Buffer.from("664c614380000022040004000000000010980ac442f00000000000000000000000000000000000000000", "hex");
const flacFrame = Buffer.from("fff8a91800070000000000007646", "hex");
const invalidAudio = [
	Buffer.from("ID3"), id3, mp3Frame.subarray(0, 4), mp3Frame.subarray(0, -1),
	Buffer.concat([id3, mp3Frame.subarray(0, 4)]),
	Buffer.concat([Buffer.from("49443303000000000080", "hex"), mp3Frame]),
	Buffer.concat([id3v4.subarray(0, -1), Buffer.from([9]), mp3Frame]),
	Buffer.concat([id3v4.subarray(0, -10), mp3Frame]),
	flacHeader, Buffer.concat([flacHeader, Buffer.alloc(64)]),
];

module.exports = { mp3Frame, id3, id3v4, adts, flacHeader, flacFrame, invalidAudio };
