import { createBrowserRouter } from "react-router-dom";
import { AppLayout } from "@/app/layout/AppLayout";
import { HomeRedirect } from "@/app/pages/HomeRedirect";
import { NotFoundPage } from "@/app/pages/NotFoundPage";
import { LeaderboardPage } from "@/features/leaderboard/pages/LeaderboardPage";

export const router = createBrowserRouter([
    {
        path: "/",
        element: <AppLayout />,
        children: [
            // The site opens directly on the club's leaderboard.
            { index: true, element: <HomeRedirect /> },
            { path: "leaderboard/:org", element: <LeaderboardPage /> },
            { path: "*", element: <NotFoundPage /> },
        ],
    },
]);
