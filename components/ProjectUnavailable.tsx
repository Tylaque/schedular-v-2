import { Info } from "lucide-react";
import { NOT_TAKING_BOOKINGS } from "@/lib/project-booking";

/** Public message for links to a project that is deleted or not taking bookings. */
export default function ProjectUnavailable({ notTakingBookings = false }: { notTakingBookings?: boolean }) {
  return (
    <main className="min-h-screen bg-gray-50 dark:bg-gray-950 flex items-start justify-center p-4 pt-12">
      <div className="w-full max-w-md bg-white dark:bg-gray-900 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700 p-6 text-center">
        <Info className="w-6 h-6 mx-auto text-gray-500 dark:text-gray-400" aria-hidden="true" />
        <h1 className="mt-3 text-lg font-bold text-gray-900 dark:text-gray-50">
          {notTakingBookings ? NOT_TAKING_BOOKINGS : "This project is no longer available"}
        </h1>
        {notTakingBookings ? (
          <>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              If you have questions, please contact the person who sent you this link.
            </p>
            <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
              Already booked? You can still view or cancel your booking using the link in your confirmation email.
            </p>
          </>
        ) : (
          <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">
            This link can&apos;t be used any more. If you have questions, please contact the person who sent it to you.
          </p>
        )}
      </div>
    </main>
  );
}
