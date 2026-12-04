import { create } from "zustand";
import type { MusicAsset } from "@/types/musicStudio";

type VaultState = {
  assets: MusicAsset[];
  loading: boolean;
  setAssets: (assets: MusicAsset[]) => void;
  setLoading: (loading: boolean) => void;
  upsertAsset: (asset: MusicAsset) => void;
  removeAsset: (id: string) => void;
};

export const useVaultStore = create<VaultState>((set) => ({
  assets: [],
  loading: false,
  setAssets: (assets) => set({ assets }),
  setLoading: (loading) => set({ loading }),
  upsertAsset: (asset) => set((s) => ({ assets: [asset, ...s.assets.filter((a) => a.id !== asset.id)] })),
  removeAsset: (id) => set((s) => ({ assets: s.assets.filter((a) => a.id !== id) })),
}));
