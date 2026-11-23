// 매니페스트(trek-plugin.json)의 권한과 같은 목록. 가짜 호스트에 그대로 준다.
export const IMPORT_GRANTS: readonly string[] = [
  'http:outbound:tour.yanolja.com',
  'http:outbound:multimedia.yanolja.com',
  'http:outbound:media.triple.guide',
  'http:outbound:yaimg.yanolja.com',
  'http:outbound:image6.yanolja.com',
  'db:own',
  'db:create:trips',
  'db:read:trips',
  'db:write:places',
  'db:write:itinerary',
  'db:write:daynotes',
  'db:write:reservations',
  'db:write:files',
  'db:read:categories',
  'db:meta',
  'hook:user-data',
];
