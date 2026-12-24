export function POST() {
  return Response.json({ error: 'Only image and video generation are available' }, { status: 410 });
}
