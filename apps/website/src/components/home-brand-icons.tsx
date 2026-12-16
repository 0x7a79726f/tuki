// Next.js and Tailwind CSS paths from Simple Icons (CC0): https://github.com/simple-icons/simple-icons
// discord.js: https://github.com/discordjs/discord.js/blob/main/apps/website/public/logo.svg
// Oxc: https://github.com/voidzero-dev/community-design-resources
// The marks remain the trademarks of their respective owners.

export function NextJsIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">
            <path d="M18.665 21.978C16.758 23.255 14.465 24 12 24 5.377 24 0 18.623 0 12S5.377 0 12 0s12 5.377 12 12c0 3.583-1.574 6.801-4.067 9.001L9.219 7.2H7.2v9.596h1.615V9.251l9.85 12.727Zm-3.332-8.533 1.6 2.061V7.2h-1.6v6.245Z" />
        </svg>
    );
}

// The D.JS symbol is taken from the upstream discord.js wordmark.
export function DiscordJsIcon() {
    return (
        <svg viewBox="3620 -350 1650 1650" fill="none" aria-hidden="true" focusable="false">
            <defs>
                <mask
                    id="tuki-djs-mark"
                    maskUnits="userSpaceOnUse"
                    x="3979"
                    y="20"
                    width="1245"
                    height="907"
                    style={{ maskType: 'alpha' }}
                >
                    <path
                        d="M4685.1 692.37C4747.89 751.167 4832.06 791.257 4913.55 791.257C5011.09 791.257 5065.87 747.156 5065.87 679.006C5065.87 606.85 5009.75 584.134 4929.59 550.728L4810.68 498.614C4723.84 462.533 4634.33 394.383 4634.33 266.097C4634.33 127.126 4757.25 20.2217 4926.92 20.2217C5029.79 20.2217 5128.66 62.9858 5196.8 131.136L5116.63 230.019C5061.85 183.252 5001.74 155.187 4926.92 155.187C4844.08 155.187 4790.64 193.941 4790.64 258.082C4790.64 326.232 4857.45 351.623 4929.59 381.019L5047.17 430.464C5151.37 474.558 5223.51 540.035 5223.51 666.98C5223.51 808.627 5105.94 926.221 4909.56 926.221C4791.98 926.221 4678.42 879.451 4595.59 797.937L4685.1 692.37Z"
                        fill="white"
                    />
                    <path
                        d="M4362.62 20.2217H4514.42V625.218C4514.42 785.559 4419.32 925.689 4236.89 925.689C4112.78 933.776 4006.36 848.244 3979.19 761.134C4001.8 757.707 4023.82 754.196 4051.3 745.549C4073.15 738.673 4105.83 723.903 4105.83 723.903C4130.43 763.127 4173.98 789.193 4223.6 789.193C4300.39 789.193 4362.64 726.761 4362.64 649.746L4362.62 20.2217Z"
                        fill="white"
                    />
                </mask>
            </defs>
            <g mask="url(#tuki-djs-mark)">
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M3958.82 72.292L4012.02 47.467C4066.83 24.1022 4174.84 -22.6272 4282.85 -34.3096C4390.86 -45.992 4498.87 -22.6272 4606.88 -28.4684C4713.28 -34.3096 4821.29 -69.3567 4929.3 -45.992C5037.31 -22.6272 5145.32 59.1493 5200.14 101.498L5253.33 142.386V247.527H5200.14C5145.32 247.527 5037.31 247.527 4929.3 247.527C4821.29 247.527 4713.28 247.527 4606.88 247.527C4498.87 247.527 4390.86 247.527 4282.85 247.527C4174.84 247.527 4066.83 247.527 4012.02 247.527H3958.82V72.292Z"
                    fill="#FF5C5C"
                />
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M3958.82 76.645L4012.02 115.335C4066.83 154.026 4174.84 233.019 4282.85 233.019C4390.86 233.019 4498.87 154.026 4606.88 128.232C4713.28 102.439 4821.29 128.232 4929.3 141.129C5037.31 154.026 5145.32 154.026 5200.14 154.026H5253.33V426.47H5200.14C5145.32 426.47 5037.31 426.47 4929.3 426.47C4821.29 426.47 4713.28 426.47 4606.88 426.47C4498.87 426.47 4390.86 426.47 4282.85 426.47C4174.84 426.47 4066.83 426.47 4012.02 426.47H3958.82V76.645Z"
                    fill="#F79454"
                />
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M3958.82 247.527L4012.02 265.951C4066.83 284.375 4174.84 321.223 4282.85 321.223C4390.86 321.223 4498.87 284.375 4606.88 275.163C4713.28 265.951 4821.29 284.375 4929.3 316.617C5037.31 348.859 5145.32 396.071 5200.14 419.101L5253.33 442.131V497.403H5200.14C5145.32 497.403 5037.31 497.403 4929.3 497.403C4821.29 497.403 4713.28 497.403 4606.88 497.403C4498.87 497.403 4390.86 497.403 4282.85 497.403C4174.84 497.403 4066.83 497.403 4012.02 497.403H3958.82V247.527Z"
                    fill="#FFDB5C"
                />
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M3958.82 407.125L4012.76 420.44C4066.7 433.755 4174.57 460.384 4282.45 460.384C4390.32 460.384 4498.2 433.755 4606.08 440.412C4713.95 447.07 4821.83 487.014 4929.71 487.014C5037.58 487.014 5145.46 447.07 5199.4 427.098L5253.33 407.125V766.624H5199.4C5145.46 766.624 5037.58 766.624 4929.71 766.624C4821.83 766.624 4713.95 766.624 4606.08 766.624C4498.2 766.624 4390.32 766.624 4282.45 766.624C4174.57 766.624 4066.7 766.624 4012.76 766.624H3958.82V407.125Z"
                    fill="#5CFF9D"
                />
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M5253.34 600.577L5200.14 613.169C5145.33 625.76 5037.31 650.943 4929.3 644.648C4821.29 638.352 4713.28 600.577 4605.27 600.577C4498.87 600.577 4390.86 638.352 4282.85 657.239C4174.84 677.7 4066.83 677.7 4012.02 677.7H3958.82V866.573H4012.02C4066.83 866.573 4174.84 866.573 4282.85 866.573C4390.86 866.573 4498.87 866.573 4605.27 866.573C4713.28 866.573 4821.29 866.573 4929.3 866.573C5037.31 866.573 5145.33 866.573 5200.14 866.573H5253.34V600.577Z"
                    fill="#5C6CFF"
                />
                <path
                    fillRule="evenodd"
                    clipRule="evenodd"
                    d="M3958.82 760.175L4090.21 692.467C4132.12 760.175 4174.84 794.363 4282.85 798.637C4390.86 802.91 4498.87 772.266 4606.88 772.266C4713.28 772.266 4821.29 802.91 4929.3 798.637C5037.31 794.363 5179.98 760.175 5229.96 740.024L5253.33 760.175V940.73H5200.14C5145.32 940.73 5037.31 940.73 4929.3 940.73C4821.29 940.73 4713.28 940.73 4606.88 940.73C4498.87 940.73 4390.86 940.73 4282.85 940.73C4174.84 940.73 4066.83 940.73 4012.02 940.73H3958.82V760.175Z"
                    fill="#B75CFF"
                />
            </g>
            <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M4264.21 348.906C4264.21 282.978 4251.78 225.648 4226.94 175.965C4201.14 127.234 4163.88 89.0164 4114.19 61.3076C4064.51 33.5989 4004.32 20.2217 3932.65 20.2217H3667.03V689.056H3892.98H3920.23C3986.6 689.056 4037.45 678.548 4084.65 654.747C4084.59 653.088 4084.57 651.421 4084.57 649.746C4084.57 572.732 4146.82 510.3 4223.61 510.3C4225.89 510.3 4228.16 510.355 4230.41 510.464C4254.5 461.424 4264.21 412.805 4264.21 348.906ZM3827.55 163.544V545.734H3918.32C3976.61 545.734 4020.56 528.534 4050.18 493.183C4079.8 458.785 4095.08 411.967 4095.08 351.772C4095.08 292.533 4080.75 246.67 4052.09 213.229C4023.42 179.786 3980.43 163.544 3924.05 163.544H3827.55Z"
                fill="currentColor"
            />
            <path
                d="M4311.87 649.747C4311.87 698.271 4272.53 737.606 4224.01 737.606C4175.49 737.606 4136.15 698.271 4136.15 649.747C4136.15 601.222 4175.49 561.887 4224.01 561.887C4272.53 561.887 4311.87 601.222 4311.87 649.747Z"
                fill="currentColor"
            />
        </svg>
    );
}

// Official full-color Oxc mark from VoidZero's community design resources.
export function OxcIcon() {
    return (
        <svg viewBox="0 0 48 46" fill="none" aria-hidden="true" focusable="false">
            <path
                d="M30.3164 6.78876C30.3164 8.03817 31.3289 9.05063 32.5783 9.05063H41.1605C42.1687 9.05063 42.6727 10.2699 41.9597 10.9808L30.9777 21.9627C30.5534 22.3871 30.3143 22.9622 30.3143 23.5633V27.318C30.3143 28.8797 31.8631 29.9633 33.2332 29.2179C34.6291 28.4597 35.928 27.542 37.102 26.4908C37.5673 26.075 38.2825 26.0707 38.7241 26.5145L46.7225 34.5129C47.1642 34.9545 47.1663 35.6718 46.7096 36.0984C40.6435 41.7746 32.49 45.2514 23.5265 45.2514C14.563 45.2514 6.40947 41.7746 0.343332 36.0984C-0.113351 35.6718 -0.111197 34.9545 0.330408 34.5129L8.32883 26.5145C8.77044 26.0729 9.48563 26.075 9.95092 26.4908C11.1249 27.542 12.4239 28.4597 13.8198 29.2179C15.192 29.9633 16.7387 28.8797 16.7387 27.318V23.5633C16.7387 22.9622 16.4996 22.3871 16.0752 21.9627L5.09327 10.9808C4.38024 10.2677 4.88432 9.05063 5.89247 9.05063H14.4747C15.7241 9.05063 16.7366 8.03817 16.7366 6.78876V1.13191C16.7366 0.507206 17.2428 0.000976562 17.8675 0.000976562H29.179C29.8037 0.000976562 30.31 0.507206 30.31 1.13191V6.78876H30.3164Z"
                fill="#00F7F1"
            />
            <mask
                id="tuki-oxc-mask0_2002_17235"
                style={{ maskType: 'alpha' }}
                maskUnits="userSpaceOnUse"
                x="0"
                y="0"
                width="48"
                height="46"
            >
                <path
                    d="M30.3164 6.78778C30.3164 8.0372 31.3289 9.04966 32.5783 9.04966H41.1605C42.1687 9.04966 42.6727 10.2689 41.9597 10.9798L30.9777 21.9617C30.5534 22.3861 30.3143 22.9613 30.3143 23.5623V27.317C30.3143 28.8788 31.8631 29.9623 33.2332 29.217C34.6291 28.4587 35.928 27.541 37.102 26.4898C37.5673 26.074 38.2825 26.0697 38.7241 26.5135L46.7225 34.5119C47.1642 34.9535 47.1663 35.6709 46.7096 36.0974C40.6435 41.7736 32.49 45.2504 23.5265 45.2504C14.563 45.2504 6.40947 41.7736 0.343332 36.0974C-0.113351 35.6709 -0.111197 34.9535 0.330408 34.5119L8.32883 26.5135C8.77044 26.0719 9.48563 26.074 9.95092 26.4898C11.1249 27.541 12.4239 28.4587 13.8198 29.217C15.192 29.9623 16.7387 28.8788 16.7387 27.317V23.5623C16.7387 22.9613 16.4996 22.3861 16.0752 21.9617L5.09327 10.9798C4.38024 10.2668 4.88432 9.04966 5.89247 9.04966H14.4747C15.7241 9.04966 16.7366 8.0372 16.7366 6.78778V1.13094C16.7366 0.506229 17.2428 0 17.8675 0H29.179C29.8037 0 30.31 0.506229 30.31 1.13094V6.78778H30.3164Z"
                    fill="#D9D9D9"
                />
            </mask>
            <g mask="url(#tuki-oxc-mask0_2002_17235)">
                <g filter="url(#tuki-oxc-filter0_f_2002_17235)">
                    <ellipse
                        cx="4.61781"
                        cy="21.5008"
                        rx="4.61781"
                        ry="21.5008"
                        transform="matrix(0 -1 -1 0 44.8984 50.5938)"
                        fill="#93FFFC"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter1_f_2002_17235)">
                    <ellipse
                        cx="4.61781"
                        cy="21.5008"
                        rx="4.61781"
                        ry="21.5008"
                        transform="matrix(-0.369097 -0.929391 -0.929391 0.369097 63.27 40.3674)"
                        fill="#00FF79"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter2_f_2002_17235)">
                    <ellipse
                        cx="5.20127"
                        cy="44.0116"
                        rx="4.61781"
                        ry="21.5008"
                        transform="rotate(-68.3401 5.20127 44.0116)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter3_f_2002_17235)">
                    <ellipse
                        cx="31.9275"
                        cy="28.892"
                        rx="3.71516"
                        ry="6.26821"
                        transform="rotate(-135.197 31.9275 28.892)"
                        fill="#93FFFC"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter4_f_2002_17235)">
                    <ellipse
                        cx="33.8425"
                        cy="25.4455"
                        rx="3.71516"
                        ry="6.26821"
                        transform="rotate(-135.197 33.8425 25.4455)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter5_f_2002_17235)">
                    <ellipse
                        cx="33.4592"
                        cy="6.29708"
                        rx="3.71516"
                        ry="6.26821"
                        transform="rotate(-135.197 33.4592 6.29708)"
                        fill="#93FFFC"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter6_f_2002_17235)">
                    <ellipse
                        cx="34.6082"
                        cy="4.76558"
                        rx="3.71516"
                        ry="6.26821"
                        transform="rotate(-135.197 34.6082 4.76558)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter7_f_2002_17235)">
                    <ellipse
                        cx="3.71516"
                        cy="6.26821"
                        rx="3.71516"
                        ry="6.26821"
                        transform="matrix(0.709532 -0.704673 -0.704673 -0.709532 17.2412 36.7234)"
                        fill="#93FFFC"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter8_f_2002_17235)">
                    <ellipse
                        cx="3.71516"
                        cy="6.26821"
                        rx="3.71516"
                        ry="6.26821"
                        transform="matrix(0.709532 -0.704673 -0.704673 -0.709532 14.5601 33.2769)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter9_f_2002_17235)">
                    <ellipse
                        cx="3.71516"
                        cy="6.26821"
                        rx="3.71516"
                        ry="6.26821"
                        transform="matrix(0.709532 -0.704673 -0.704673 -0.709532 14.5601 13.3625)"
                        fill="#93FFFC"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter10_f_2002_17235)">
                    <ellipse
                        cx="3.71516"
                        cy="6.26821"
                        rx="3.71516"
                        ry="6.26821"
                        transform="matrix(0.709532 -0.704673 -0.704673 -0.709532 14.1777 11.0649)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter11_f_2002_17235)">
                    <ellipse
                        cx="3.71516"
                        cy="11.949"
                        rx="3.71516"
                        ry="11.949"
                        transform="matrix(0.709532 -0.704673 -0.704673 -0.709532 14.9434 28.6812)"
                        fill="#0060FF"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter12_f_2002_17235)">
                    <ellipse
                        cx="38.9946"
                        cy="14.5212"
                        rx="3.71516"
                        ry="11.949"
                        transform="rotate(-135.197 38.9946 14.5212)"
                        fill="#00FF79"
                    />
                </g>
                <g filter="url(#tuki-oxc-filter13_f_2002_17235)">
                    <ellipse
                        cx="4.61781"
                        cy="21.5008"
                        rx="4.61781"
                        ry="21.5008"
                        transform="matrix(0 -1 -1 0 44.8984 52.5085)"
                        fill="#0060FF"
                    />
                </g>
            </g>
            <defs>
                <filter
                    id="tuki-oxc-filter0_f_2002_17235"
                    x="-7.29414"
                    y="32.167"
                    width="61.3837"
                    height="27.6178"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter1_f_2002_17235"
                    x="12.3353"
                    y="25.7967"
                    width="58.495"
                    height="36.4298"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter2_f_2002_17235"
                    x="-24.0461"
                    y="25.7967"
                    width="58.495"
                    height="36.4298"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter3_f_2002_17235"
                    x="17.5916"
                    y="14.5394"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter4_f_2002_17235"
                    x="19.5066"
                    y="11.0928"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter5_f_2002_17235"
                    x="19.1233"
                    y="-8.05562"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter6_f_2002_17235"
                    x="20.2723"
                    y="-9.58711"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter7_f_2002_17235"
                    x="1.12432"
                    y="15.3052"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter8_f_2002_17235"
                    x="-1.55684"
                    y="11.8587"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter9_f_2002_17235"
                    x="-1.55684"
                    y="-8.05562"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter10_f_2002_17235"
                    x="-1.93916"
                    y="-10.3532"
                    width="28.6718"
                    height="28.7055"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter11_f_2002_17235"
                    x="-8.85762"
                    y="-0.481641"
                    width="36.0336"
                    height="36.1332"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter12_f_2002_17235"
                    x="20.9778"
                    y="-3.54536"
                    width="36.0336"
                    height="36.1332"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
                <filter
                    id="tuki-oxc-filter13_f_2002_17235"
                    x="-7.29414"
                    y="34.0818"
                    width="61.3837"
                    height="27.6178"
                    filterUnits="userSpaceOnUse"
                    colorInterpolationFilters="sRGB"
                >
                    <feFlood flood-opacity="0" result="BackgroundImageFix" />
                    <feBlend
                        mode="normal"
                        in="SourceGraphic"
                        in2="BackgroundImageFix"
                        result="shape"
                    />
                    <feGaussianBlur
                        stdDeviation="4.59556"
                        result="effect1_foregroundBlur_2002_17235"
                    />
                </filter>
            </defs>
        </svg>
    );
}

export function TailwindIcon() {
    return (
        <svg viewBox="0 0 24 24" fill="#06B6D4" aria-hidden="true" focusable="false">
            <path d="M12.001,4.8c-3.2,0-5.2,1.6-6,4.8c1.2-1.6,2.6-2.2,4.2-1.8c0.913,0.228,1.565,0.89,2.288,1.624 C13.666,10.618,15.027,12,18.001,12c3.2,0,5.2-1.6,6-4.8c-1.2,1.6-2.6,2.2-4.2,1.8c-0.913-0.228-1.565-0.89-2.288-1.624 C16.337,6.182,14.976,4.8,12.001,4.8z M6.001,12c-3.2,0-5.2,1.6-6,4.8c1.2-1.6,2.6-2.2,4.2-1.8c0.913,0.228,1.565,0.89,2.288,1.624 c1.177,1.194,2.538,2.576,5.512,2.576c3.2,0,5.2-1.6,6-4.8c-1.2,1.6-2.6,2.2-4.2,1.8c-0.913-0.228-1.565-0.89-2.288-1.624 C10.337,13.382,8.976,12,6.001,12z" />
        </svg>
    );
}
