import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { request } from "@/shared/api/client";

export interface LinkStatus {
    /** False when the server has no MCID sign-in configured: hide the whole panel. */
    enabled: boolean;
    member: { name: string } | null;
    /**
     * The GitHub account linked to the signed-in member, if any. `verified` is false for a
     * username typed before GitHub sign-in existed: it does not count until it is verified.
     */
    github: { login: string; verified: boolean } | null;
}

const statusKey = ["link", "me"] as const;

export const useLinkStatus = () =>
    useQuery({
        queryKey: statusKey,
        queryFn: ({ signal }) => request<LinkStatus>("/link/me", { signal }),
        staleTime: 60_000,
        retry: false,
    });

export const useSignOut = () => {
    const queryClient = useQueryClient();
    return useMutation({
        mutationFn: () => request<void>("/auth/logout", { method: "POST" }),
        onSuccess: () => queryClient.invalidateQueries({ queryKey: statusKey }),
    });
};
