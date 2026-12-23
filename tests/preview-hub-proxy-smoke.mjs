import assert from 'node:assert/strict';
import { test } from 'node:test';
import handler, { readPreviewHub, QA_HUB_ORIGIN, CONSOLE_ORIGIN } from '../api/preview-hub.js';

test('read-only proxy forwards only the exact endpoint, bearer and scoped preview cookie', async () => {
  let calls = 0;
  const output = await readPreviewHub('entitlements', 'Bearer fixture.jwt', 'fixture-share', async (url,options) => {
    calls++;
    const u=new URL(url);
    assert.equal(u.origin,QA_HUB_ORIGIN);
    assert.equal(u.pathname,'/api/entitlements/me');
    assert.equal(options.headers.get('Authorization'),'Bearer fixture.jwt');
    assert.equal(options.headers.get('Origin'),CONSOLE_ORIGIN);
    if (calls===1) {
      assert.equal(u.searchParams.get('_vercel_share'),'fixture-share');
      assert.equal(options.headers.has('Cookie'),false);
      return new Response(null,{status:302,headers:{Location:'/api/entitlements/me','Set-Cookie':'_vercel_jwt=fixture; Secure; HttpOnly'}});
    }
    assert.equal(u.searchParams.has('_vercel_share'),false);
    assert.equal(options.headers.get('Cookie'),'_vercel_jwt=fixture');
    return Response.json({signedIn:true,hasMix:false});
  });
  assert.equal(calls,2);
  assert.deepEqual(output,{status:200,body:{signedIn:true,hasMix:false}});
});

test('unexpected redirects and HTML protection responses fail closed',async()=>{
  await assert.rejects(readPreviewHub('entitlements','Bearer fixture.jwt','share',async()=>new Response(null,{status:302,headers:{Location:'https://other.example/api/entitlements/me'}})));
  await assert.rejects(readPreviewHub('entitlements','Bearer fixture.jwt','share',async()=>new Response('Login',{status:401,headers:{'Content-Type':'text/html'}})));
  await assert.rejects(readPreviewHub('https://other.example','Bearer fixture.jwt','share',async()=>{throw Error('never invoke')}));
});

test('preview-only handler rejects production and checkout requests',async()=>{
  const saved={ ...process.env };
  try {
    const make=()=>({code:0,setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
    const request={method:'GET',headers:{host:new URL(CONSOLE_ORIGIN).host},query:{resource:'entitlements'}};
    process.env.VERCEL_ENV='production';process.env.VERCEL_GIT_COMMIT_REF='main';
    let res=make();await handler(request,res);assert.equal(res.code,404);
    process.env.VERCEL_ENV='preview';process.env.VERCEL_GIT_COMMIT_REF='feature/mixforge-console';
    res=make();await handler({...request,method:'POST'},res);assert.equal(res.code,405);
    res=make();await handler({...request,query:{resource:'product-token'}},res);assert.equal(res.code,401);
    res=make();await handler({...request,query:{resource:'checkout'}},res);assert.equal(res.code,404);
  } finally {
    for(const k of ['VERCEL_ENV','VERCEL_GIT_COMMIT_REF']){if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
  }
});
