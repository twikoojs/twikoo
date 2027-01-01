# FAQ

## How do I change my avatar?

[https://gravatar.com](https://gravatar.com) Register and set your avatar by email and leave the same email when commenting.

Visitors can also comment by entering their digital QQ email address and using their QQ avatar.

## How do I change or reset the administrator password?

[云开发控制台](https://console.cloud.tencent.com/tcb/database/collection/config)Edit the configuration, delete the `config.ADMIN_PASS `configuration item, and then go to the Twikoo administration panel to reset the password.

## How to get the private key file of the admin panel?

1. [环境 - 登录授权](https://console.cloud.tencent.com/tcb/env/login)Click "Private Key Download" on the right of "Custom Login" to download the private key file
2. Open the private key file with a text editor and copy all the contents
3. Click the "pinion" (settings) icon in the comment window, paste the contents of the private key file, and set the administrator password

## How to turn on article visit statistics?

You can add where you need to show the number of article visits:

```html
<span id="twikoo_visitors">0</span>
```

to display the number of visits. We do not support site-wide visit statistics at the moment.

## How can I test if the Akismet anti-spam configuration is in effect?

Please fill in `viagra-test-123` as a nickname, or `akismet-guaranteed-spam@example.com` as an email address to post a comment, which will definitely be considered as a spam comment.

Note that due to the slow response time of the Akismet service (about 6 seconds), which affects the user experience, Twikoo adopts a "release first, detect later" policy, and spam comments will be visible for a short time after they are posted.

## How are free resources calculated?

[环境总览](https://console.cloud.tencent.com/tcb/env/overview)See resource usage. twikoo consumes **database** and **cloud functions**, both with a free usage of -

- Database: 50,000 reads/day, 50,000 writes/day
- Cloud functions: 40,000 GBs/month

The memory consumption of Twikoo cloud functions is constant at 0.1GB, which means that Twikoo cloud functions have a running time of up to 400,000 seconds per month, and the bottleneck of free resources is mainly in the daily read limit of the database. It is recommended that webmasters pay attention to the usage of free resources.

## How do I enable Katex support?

Twikoo supports Katex formulas, but to limit the package size of Twikoo, Twikoo does not have the full Katex built-in, you need to [load katex.js additionally in the page](https://katex.org/docs/browser.html).

example

```html
<head>
  <link
    rel="stylesheet"
    href="https://cdn.jsdelivr.net/npm/katex@0.12.0/dist/katex.min.css"
    integrity="sha384-AfEj0r4/OFrOo5t7NnNe46zW/tFgW6x/bCJG8FqQCEo3+Aro6EYUG4+cU+KJWu/X"
    crossorigin="anonymous"
  />
  <script
    defer
    src="https://cdn.jsdelivr.net/npm/katex@0.12.0/dist/katex.min.js"
    integrity="sha384-g7c+Jr9ZivxKLnZTDUhnkOnsh30B4H0rpLUpJ4jAIKs4fnJI+sEnkvrMWph2EDg4"
    crossorigin="anonymous"
  ></script>
  <script
    defer
    src="https://cdn.jsdelivr.net/npm/katex@0.12.0/dist/contrib/auto-render.min.js"
    integrity="sha384-mll67QQFJfxn0IYznZYonOWZ644AWYC+Pt2cHqMaRhXVrursRwvLnLaebdGIlYNa"
    crossorigin="anonymous"
  ></script>
</head>
```

After loading, you can send `$$c = \pm\sqrt{a^2 + b^2}$$` to test the effect.

![katex](../static/katex.png)

You can also pass in a custom katex configuration during `twikoo.init`, see [Katex Auto-render Extension](https://katex.org/docs/autorender.html) for details.

```js
twikoo.init({
  envId: "Environment id",
  el: "#tcomment",
  katex: {
    delimiters: [
      { left: "$$", right: "$$", display: true },
      { left: "$", right: "$", display: false },
      { left: "\\(", right: "\\)", display: false },
      { left: "\\[", right: "\\]", display: true },
    ],
    throwOnError: false,
  },
});
```

## How to configure anti-spam?

### Using Tencent Cloud Content Security Service

Twikoo supports access to Tencent Cloud Text Content Detection, which uses deep learning technology to identify harmful content involving pornography, politics, terrorism, etc. It also supports user-configurable thesaurus to combat customized offending text.

Tencent Cloud text content detection is a paid service, offering a 1-month free trial, after which the price is 25 RMB per 10,000 entries. If you don't have high requirements for anti-spam comments, you can also use the free Akismet.

How to apply for Tencent Cloud Text Content Inspection?

1. Visit [Tencent Cloud Console - Text Content Security](https://console.cloud.tencent.com/cms/text/overview) to open the text content security service
2. Visit [Tencent Cloud Console - User List](https://console.cloud.tencent.com/cam), click New User, and click Quick Create.
3. Enter the user name, select "Programmatic Access" as the access method, cancel "AdministratorAccess" as the user privilege, and only check the box "QcloudTMSFullAccess". QcloudTMSFullAccess".
4. Click "Create User". 5.
5. Copy the "SecretId" and "SecretKey" from the "Successful New User" page to the Twikoo administration panel Configure them in the "Anti-Spam" module
6. Test the anti-spam effect

After success, webmasters can configure custom text content filtering in [Tencent Cloud Console - Custom Library Management](https://console.cloud.tencent.com/cms/text/lib).

### Using Akismet Anti-Spam Service

Akismet (Automattic Kismet) is a widely used spam filtering system by Matt Mullenweg, the founder of WordPress, Akismet is also the default plugin installed in WordPress and is very widely used. The goal of the design is to help blog sites to filter spam messages.

1. Register [akismet.com](https://akismet.com)
2. Select Akismet Personal subscription, copy the Akismet API Key and configure it in the Twikoo admin panel "Anti-Spam" module

### Configure Jev Anti-Spam Service

[Jev / System One](https://api.typesafe.ai/docs) is a structured decision model provided by TypeSafe. Unlike an LLM that generates text, Jev returns a predefined yes/no decision with a probability. Twikoo sends the comment text, nickname, and website together as structured state and uses the returned spam probability to classify the comment.

After obtaining an API key from TypeSafe, configure the following fields in the Twikoo admin panel under Anti-Spam:

- `JEV_API_KEY`: Jev API key.
- `JEV_API_ENDPOINT`: API endpoint URL, default `https://api.typesafe.ai/v1/systemone`.
- `JEV_MODEL`: Model name, default `jev-latest`.
- `JEV_SPAM_THRESHOLD`: Spam probability threshold from 0 to 1, default `0.85`.

Example:

```text
JEV_API_ENDPOINT=https://api.typesafe.ai/v1/systemone
JEV_MODEL=jev-latest
JEV_SPAM_THRESHOLD=0.85
```

Jev evaluates the comment text, nickname, and website together. For example, a harmless-looking comment may still be classified as spam when the nickname or website is clearly being used for SEO, commercial promotion, or link spam. Genuine personal blogs, developer websites, and project pages are not treated as spam merely because a URL is present.

Anti-spam services are selected in this order:

```text
Tencent Cloud TMS → Akismet → Jev → LLM
```

Only the first configured service is used. If Tencent Cloud TMS or Akismet is configured, Jev will not be called. If Jev is configured, the LLM spam detector will not be called.

### Configure VPNDetection

[VPNDetection](https://vpndetection.io/) looks up the IP address each comment was sent from. If it's a VPN or Tor, the comment is marked as spam and you can restore it in the admin panel. It works alongside the service above, and comments that service has already marked aren't looked up.

Get a [free API key](https://app.vpndetection.io/auth/signup), then configure the following fields in the Twikoo admin panel under Anti-Spam:

- `VPNDETECTION_KEY`: VPNDetection API key.
- `VPNDETECTION_TYPES`: Which comments are marked, `vpn`, `tor` or both separated by a comma. Default `vpn,tor`.

Plenty of readers use a VPN every day, so set `VPNDETECTION_TYPES` to `tor` if too many comments are marked. The commenter's IP address is sent to `api.vpndetection.io` ([terms](https://vpndetection.io/terms), [privacy policy](https://vpndetection.io/privacy)), and nothing else about the comment is. If the lookup fails, the comment stays published.

### Use IP2Location.io for the VPN or Tor check

[IP2Location.io](https://www.ip2location.io/) can be used instead of VPNDetection for the same check. It looks up the IP address each comment was sent from, and a comment sent through a VPN, Tor or a proxy is marked as spam, so you can restore it in the admin panel. Like VPNDetection, it works alongside the anti-spam service above, and comments that service has already marked aren't looked up.

Configure the following fields in the Twikoo admin panel under Anti-Spam:

- `VPN_CHECK_PROVIDER`: Set to `ip2locationio` to use IP2Location.io. Leave empty to keep using VPNDetection, which is the default.
- `IP2LOCATION_IO_API_KEY`: IP2Location.io API key, optional. Without a key, lookups are limited to 1,000 a day. A [free key](https://www.ip2location.io/sign-up) raises this to 50,000 a month. The key stays on the server and is sent in the `Authorization` header, not in the URL.
- `VPNDETECTION_TYPES`: Also applies to IP2Location.io when the response includes the detailed proxy data, which needs a paid plan. Set it to `vpn`, `tor` or both separated by a comma. Default `vpn,tor`.

Without a key, or with a free key, the response only says whether the address is a proxy, so any proxy is marked and `VPNDETECTION_TYPES` has no effect. Plenty of readers use a VPN every day, so a paid plan with `VPNDETECTION_TYPES` set to `tor` marks fewer comments. The commenter's IP address is sent to `api.ip2location.io` ([terms](https://www.ip2location.io/terms-of-service), [privacy policy](https://www.ip2location.io/privacy-policy)), and nothing else about the comment is. If the lookup fails, for example when the daily limit is reached, the comment stays published.

### Configure LLM Anti-Spam Service

Use [OpenAI SDK](https://www.npmjs.com/package/openai) compatible API services (such as DeepSeek, OpenAI, etc.) to implement more intelligent spam comment detection. Administrators can customize the prompt to flexibly define what constitutes "spam comments."

- `LLM_API_KEY`: Enter your API key.
- `LLM_API_ENDPOINT`: Enter the API endpoint URL (default `https://api.deepseek.com/v1`).
- `LLM_MODEL`: Enter the model name (default `deepseek-v4-pro`).
- `LLM_TIMEOUT`: Timeout per request in milliseconds, default `30000` (30 seconds). Must be an integer from 1 to 2147483647; empty or invalid values use the default. Timed-out requests are aborted and retried according to `LLM_MAX_RETRIES`, with a fresh timeout for each attempt.
- `LLM_MAX_RETRIES`: Maximum retries for LLM detection (default 3).
- `LLM_REQUEST_EXTRA_JSON`: Extra request body JSON (optional), merged into the `chat/completions` body. Use it for any field such as `reasoning_effort`, `temperature`, or `top_p`, e.g. `{"reasoning_effort":"none","temperature":0}`. Keys use the OpenAI snake_case naming. Custom parameters take precedence over built-in parameters and override matching body fields. Transport settings (endpoint, API key, headers, timeout) cannot be changed through this JSON; transport fields are ignored. Configure thinking through this JSON too, using only the parameters supported by your API, such as `{"thinking":{"type":"disabled"}}`, `{"enable_thinking":false}`, or `{"reasoning_effort":"none"}`. Leave it empty to send no extra parameters.

**(Optional)** Configure `LLM_SPAM_PROMPT`: Customize the prompt.

## Error encountered in login administration panel AUTH_INVALID_CUSTOM_LOGIN_TICKET

Generally, after configuring the login private key, the login private key is downloaded again, which causes the previously configured login private key to be invalid.<br>
Solution: Go to [Cloud Development Console](https://console.cloud.tencent.com/tcb/database/collection/config), database, delete the config, and then reconfigure the private key.

## Can't receive emails?

If it is a cloud function deployed by Vercel, please configure foreign mail service providers to avoid being judged as spam behavior by mail service providers. If it is other reasons, please go to Twikoo management panel, find mail test function, enter your personal mailbox and troubleshoot the reasons according to the test results.

In order to avoid performance problems caused by frequent mailbox checking, the mail configuration has a cache of about 10 minutes, if you are sure the configuration is fine but the test fails, you can wait for 10 minutes and then test again.

## Vercel can't upload images?

The Tencent Cloud environment comes with cloud storage, so you can upload images directly in the Tencent Cloud environment, and the images are saved in the cloud storage. However, Vercel environment does not, the upload image function relies on third party image bed, please configure the image bed in the admin panel, Twikoo supports the following image bed:

| Bed | Address | Features |
| ---- | ---- | ---- |
| qcloud | None | Tencent Cloud environment comes with it, can be viewed in Cloud Development - Cloud Storage |
| 7bu | https://7bu.top | Go to No Bed, powered by 杜老师，no free packages |
| see | https://s.ee | S.EE image bed, there is a free package, please register your account, `IMAGE_CDN_TOKEN` can be obtained in [Dashboard](https://s.ee/user/developers/) |
| [lsky-pro](https://www.lsky.pro) | Private Deployment | LankenGraphics 2.0 version, `IMAGE_CDN` please configure the URL address of the home page of the graph bed (such as `https://7bu.top`), `IMAGE_CDN_TOKEN` get way please refer to the tutorial [杜老师 said the graph bed: new version Go not to the bed Token acquisition and emptying](https://dusays.com/454/), the format of the obtained token should be `1\|1bJbwlqBfnggmOMEZqXT5XusaIwqiZjCDs7r1Ob5`) |
| [PicList](https://piclist.cn/) | Self-hosted | Set `IMAGE_CDN_URL` to the service URL. For `IMAGE_CDN_TOKEN`, see [PicList docs: API Authentication](https://piclist.cn/advanced.html#%E6%8E%A5%E5%8F%A3%E9%89%B4%E6%9D%83) |
| [EasyImage2.0](https://github.com/icret/EasyImages2.0) | Self-hosted | Set `IMAGE_CDN_URL` to the API URL and `IMAGE_CDN_TOKEN` to your token |
| [Chevereto](https://chevereto.com) | Self-hosted | Set `IMAGE_CDN_URL` to your Chevereto site (e.g. `https://your-chevereto.com`) and `IMAGE_CDN_TOKEN` to your API Key (found in Dashboard → Settings → API). Requires a paid Chevereto license or a fork that supports API v1 |
| S3 / R2 / MinIO | S3-compatible service | Set `IMAGE_CDN` to `s3`, then configure `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and related options; configure `S3_FORCE_PATH_STYLE` according to endpoint type: keep it empty or `true` for Cloudflare R2, MinIO, and other path-style endpoints, and set it to `false` for bucket-bound custom domains, such as Tencent Cloud COS custom domains |

## Can self-hosted deployments connect to an external database?

By default, Twikoo's self-hosted version uses LokiJS, a built-in database with a capacity of approximately 1 GB. No external database is required. Data is stored in a `data` directory relative to where Twikoo was started; you can back it up by simply copying that directory.

If you have a MongoDB instance, you can use it as an external database by setting the environment variable `MONGODB_URI` to your connection string, for example: `mongodb://<username>:<password>@<host>/`.

## Comment submission fails with error 0 and the admin panel is inaccessible?

On a page with the comment box, open your browser's developer tools (F12 on Windows), go to the **Console** tab, and look for errors containing the keyword `twikoo`.

**ERR_BLOCKED_BY_CLIENT** — Disable your ad blocker or whitelist the current site, then refresh.

**ERR_CONNECTION_CLOSED / ERR_CONNECTION_TIMED_OUT / ERR_CONNECTION_RESET** — Check whether your network can reach the cloud function. Some regions cannot access Vercel or similar services; try a different deployment method.

**`Access to fetch at 'https://tcb-api.tencentcloudapi.com/web?env=...' has been blocked by CORS policy`** — Make sure your frontend JS is up to date and that `envId` starts with `https://`.

**`No 'Access-Control-Allow-Origin' header is present`** — Visit your `envId` URL directly to check whether the cloud function is running. If not, redeploy it carefully. If it is running, start the site on localhost, go to **Admin Panel → Configuration → General**, clear the `CORS_ALLOW_ORIGIN` field, save, and refresh.

For any other error, please [open an issue](https://github.com/twikoojs/twikoo/issues/new) and include the full error message.

## Can it be deployed privately?

Yes.
