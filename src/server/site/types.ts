type Named = { name: string; nameEn: string | null };

export type SiteBranch = Named & {
  id: string;
  code: string;
  address: string | null;
  addressEn: string | null;
  mapUrl: string | null;
  /** Free text as the owner typed it (several numbers, separated by a comma, a slash or a dash). */
  phones: string | null;
};

export type SiteTeacher = Named & {
  id: string;
  branchId: string;
  bio: string | null;
  bioEn: string | null;
  /** `teacher_photos.updated_at` in milliseconds, or null when the teacher has no photo. */
  photoVersion: number | null;
  subjects: (Named & { id: string })[];
};

export type SiteGroup = {
  id: string;
  level: Named & { id: string; sortOrder: number };
  subject: Named & { id: string };
  teacher: Named | null;
  weekdays: number[];
  /** `HH:MM` */
  startTime: string;
  endTime: string;
};
