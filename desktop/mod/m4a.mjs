import { CustomSource, EncodedPacketSink, Input, MP4 } from "mediabunny";

// An ISO base media file may contain video only, or an empty audio track.
// Read the first actual audio packet without decoding or buffering the entire file.
export async function hasAudioPacket(size, read) {
    const source = new CustomSource({
        getSize: () => size,
        read: (start, end) => read(start, end - start),
        prefetchProfile: "fileSystem",
    });
    const input = new Input({ formats: [MP4], source });
    try {
        const track = await input.getPrimaryAudioTrack();
        if (!track) return false;
        const packet = await new EncodedPacketSink(track).getFirstPacket();
        return Boolean(packet?.data.byteLength);
    } catch (error) {
        if (error.code === "WRITE_FAILED" || error.name === "AbortError") throw error;
        return false;
    } finally {
        input.dispose();
    }
}
