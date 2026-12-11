import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { DEFAULT_ORG } from "@/shared/lib/org";

/** The site opens on the club's leaderboard, keeping the query (?scope=dev, ?link_error=…). */
export const HomeRedirect = (): ReactNode => {
    const { search } = useLocation();
    return <Navigate to={{ pathname: `/leaderboard/${DEFAULT_ORG}`, search }} replace />;
};
