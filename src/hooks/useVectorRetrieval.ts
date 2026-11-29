import { useEffect, useState, useSyncExternalStore } from "react";
import { VectorService } from "../retrieval/vectorService";
import type { Adventure } from "../types/adventure";

export function useVectorRetrieval(adventure?: Adventure) {
  const [service] = useState(() => new VectorService());
  const state = useSyncExternalStore(service.subscribe, service.getState);

  useEffect(() => {
    service.mount();
    const updateVisibility = () => service.setVisible(document.visibilityState !== "hidden");
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      service.dispose();
    };
  }, [service]);

  const adventureId = adventure?.id;
  const storyCards = adventure?.storyCards;
  useEffect(() => {
    service.setAdventure(adventureId, storyCards);
  }, [service, adventureId, storyCards]);

  return { service, state };
}
