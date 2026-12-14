# Third party notices

Material from other projects that is distributed with Virtue and is not covered by [`LICENSE`](LICENSE).

## NSFW image model

`client/core/models/nsfw_small_v1.nnef.tar`, built into every client, is converted from the MobileNetV2 model in [GantMan/nsfw_model](https://github.com/GantMan/nsfw_model), release 1.2.0. The weights come from that release's `mobilenet_v2_140_224.1.zip`, which has no license file of its own, so they are under the repository's default MIT license below. The material the repository marks as under other licenses is its training scripts ([`make_nsfw_model.py`](https://github.com/GantMan/nsfw_model/blob/1.2.0/training/make_nsfw_model.py) and [`make_nsfw_model_lib.py`](https://github.com/GantMan/nsfw_model/blob/1.2.0/training/make_nsfw_model_lib.py), Apache-2.0, from TensorFlow Hub), which Virtue does not ship. The model was fine-tuned from Google's ImageNet MobileNetV2 feature vector ([`mobilenet-v2/TensorFlow2/140-224-feature-vector`](https://www.kaggle.com/models/google/mobilenet-v2/TensorFlow2/140-224-feature-vector), first published on TensorFlow Hub as `google/imagenet/mobilenet_v2_140_224/feature_vector/4`), which Google publishes under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0).

Its license file reads:

```
This project contains third-party copyrighted material under different licenses.
Except where otherwise explicitly stated, this project is licensed as follows:

MIT License

Copyright (c) 2020 The nsfw_model Developers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
