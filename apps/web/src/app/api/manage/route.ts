import { errorResponse, json, postManage, readJson } from '../../../lib/api.ts';

export async function POST(request: Request): Promise<Response> {
  try {
    return json(await postManage(await readJson(request)));
  } catch (error) {
    return errorResponse(error, 400);
  }
}
