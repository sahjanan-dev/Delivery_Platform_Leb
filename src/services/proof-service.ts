import { createHash, randomUUID } from "node:crypto";
import { distanceMeters } from "@/lib/distance";
import { readProofFile, removeProofFile, saveProofFile } from "@/lib/proof-files";
import { DeliveryProofRepository } from "@/repository/deliveryProof-repository";
import { BadRequestException } from "@/exceptions/bad-request-exception";
import { NotFoundException } from "@/exceptions/not-found-exception";
import { orderId, type OrderWithNames } from "@/types/order-type";
import { MAX_PHOTO_BYTES, type NewProof, type ProofLocation } from "@/types/proof-type";

// Every JPEG starts with these bytes
const isJpeg = (photo: Uint8Array) => photo[0] === 0xff && photo[1] === 0xd8 && photo[2] === 0xff;

export class ProofService {
  // Checks the rider's photo and saves its file. The caller saves the row, or removes the file when it can't.
  static async save(
    order: OrderWithNames,
    location: ProofLocation,
    photo: Uint8Array | null,
    userAgent: string | null,
  ): Promise<NewProof> {
    if (!photo?.length) throw new BadRequestException("A photo is required to finish this order.", "PHOTO_NEEDED");
    if (photo.length > MAX_PHOTO_BYTES) throw new BadRequestException("This photo is too big.", "PHOTO_TOO_BIG");
    if (!isJpeg(photo)) throw new BadRequestException("The photo must be a JPEG.", "PHOTO_NOT_VALID");

    const { lat, lng, accuracyM, deviceTime } = location;
    const { lat: toLat, lng: toLng } = order.dropoff;
    const file = `${order.id}-${randomUUID()}.jpg`;
    await saveProofFile(file, photo);
    return {
      file,
      sha256: createHash("sha256").update(photo).digest("hex"),
      bytes: photo.length,
      lat,
      lng,
      accuracyM: accuracyM ?? null,
      deviceTime: deviceTime ?? null,
      distanceM: toLat !== null && toLng !== null ? distanceMeters({ lat, lng }, { lat: toLat, lng: toLng }) : null,
      userAgent: userAgent?.slice(0, 500) ?? null,
    };
  }

  // GET /api/orders/:id/proof
  static async getPhoto(params: unknown): Promise<Uint8Array<ArrayBuffer>> {
    const { id } = orderId.parse(params);
    const file = await DeliveryProofRepository.findFile(id);
    const photo = file && (await readProofFile(file));
    if (!photo) throw new NotFoundException(`Order ${id} has no photo.`);
    return photo;
  }

  // Deletes the files of erased clients. Never throws: a file that can't be deleted now stays in the list,
  // and is tried again the next time a client is erased.
  static async removeForgottenFiles(): Promise<void> {
    try {
      for (const file of await DeliveryProofRepository.filesToRemove()) {
        await removeProofFile(file);
        await DeliveryProofRepository.markRemoved(file);
      }
    } catch (err) {
      console.error("[ProofService] could not remove every erased photo:", err);
    }
  }
}
